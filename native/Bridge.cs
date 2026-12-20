using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Media;
using System.Collections.Generic;
using System.Globalization;
using System.Diagnostics;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

namespace InteractiveToast {
  public class Row {
    public string id,title;
    public bool waiting,unread,running,failed,pinned,muted;
  }
  public class Packet {
    public string op,token,xml,wave,sound,lang;
    public bool flash,tray,blink,stopFlash,probeOnly,stopBadge;
    public int count,waiting,total,countdown,sharpCount,badgeTicket;
    public Row[] items=new Row[0];
  }
  static class Bridge {
    static readonly object Gate=new object();
    static readonly Encoding Utf8=new UTF8Encoding(false);
    static readonly StreamWriter Out=new StreamWriter(Console.OpenStandardOutput(),Utf8){AutoFlush=true};
    static readonly StreamReader In=new StreamReader(Console.OpenStandardInput(),Utf8);
    const string Group="InteractiveToast";
    static Shell shell;
    static Control ui;
    static ToastNotifier notifier;
    static SoundPlayer player;
    static readonly Dictionary<string,byte[]> buffers=new Dictionary<string,byte[]>();
    static readonly Dictionary<string,System.Windows.Forms.Timer> timers=new Dictionary<string,System.Windows.Forms.Timer>();
    public static void Emit(object value) {
      lock(Gate) {
        try { Out.WriteLine(new JavaScriptSerializer().Serialize(value)); } catch(IOException) {}
      }
    }
    public static void Status(string text){Emit(new { type="status",message=text });}
    public static void Action(string args,string draft) {
      Post(delegate {
        // The host validates the tag before dispatching a single raise request.
        Emit(new {type="activate",args=args,draft=draft});
      });
    }
    internal static void Post(Action fn) {
      try {
        if(ui!=null && ui.IsHandleCreated) ui.BeginInvoke((MethodInvoker)delegate {
          try {fn();} catch(Exception e) {Status("dit:winError · 0x"+e.HResult.ToString("X8"));}
        });
      } catch(InvalidOperationException) {}
    }
    static NotificationData Progress(int remaining,int total,string lang) {
      var data=new NotificationData();
      data.SequenceNumber=(uint)(1+total-remaining);
      data.Values["remaining"]=((double)remaining/total).ToString("0.####",CultureInfo.InvariantCulture);
      data.Values["seconds"]=remaining+(lang=="en"?" s":" 秒");
      return data;
    }
    static void CancelTimer(string token) {
      System.Windows.Forms.Timer t;
      if(!timers.TryGetValue(token,out t))return;
      timers.Remove(token);
      t.Stop();
      t.Dispose();
    }
    static void Countdown(string token,int seconds,string lang) {
      CancelTimer(token);
      var clock=Stopwatch.StartNew();
      var timer=new System.Windows.Forms.Timer{ Interval=1000 };
      timers[token]=timer;
      timer.Tick+=(sender,args)=>{
        int left=seconds-(int)clock.Elapsed.TotalSeconds;
        try {
          if(left<=0) {
            CancelTimer(token);
            ToastNotificationManager.History.Remove(token,Group,Identity.Id);
          } else if(notifier.Update(Progress(left,seconds,lang),token,Group)!=NotificationUpdateResult.Succeeded) {
            CancelTimer(token);
          }
        } catch(Exception) {CancelTimer(token);}
      };
      timer.Start();
    }
    static ToastNotification Parse(Packet data) {
      var xml=new XmlDocument();
      xml.LoadXml(data.xml);
      var toast=new ToastNotification(xml);
      toast.Tag=data.token;
      toast.Group=Group;
      toast.ExpirationTime=DateTimeOffset.Now.AddSeconds(data.countdown>0?data.countdown:86400);
      if(data.countdown>0)toast.Data=Progress(data.countdown,data.countdown,data.lang);
      return toast;
    }
    static void StopSound() {
      if (player==null)return;
      player.Stop();
      var buffer=player.Stream;
      player.Dispose();
      if(buffer!=null) buffer.Dispose();
      player=null;
    }
    // On Windows 10 a new unpackaged AUMID can be missing from the settings
    // database until its first notification. Show still applies OS policy.
    static bool CanNotify(Func<NotificationSetting> read) {
      try { return read()==NotificationSetting.Enabled; }
      catch(Exception e) {
        if(e.HResult!=unchecked((int)0x80070490)) throw;
        return true;
      }
    }
    static bool CanNotify() {
      return notifier!=null && CanNotify(()=>notifier.Setting);
    }
    static void Dispatch(Packet data) {
      if(data.op=="state") {shell.State(data);return;}
      if(data.op=="raise") {shell.Raise();return;}
      if(data.op=="dismiss") {
        CancelTimer(data.token);
        ToastNotificationManager.History.Remove(data.token,Group,Identity.Id);
        return;
      }
      if(data.op!="show")return;
      if(!String.IsNullOrEmpty(data.wave))buffers[data.sound]=Convert.FromBase64String(data.wave);
      if(!CanNotify()) {
        Status("dit:enableWin");
        return;
      }
      var toast=Parse(data);
      toast.Failed+=(sender,failure)=>Status("dit:displayError · 0x"+failure.ErrorCode.HResult.ToString("X8"));
      notifier.Show(toast);
      if(data.countdown>0)Countdown(data.token,data.countdown,data.lang);
      if(data.flash) shell.Flash(true);
      byte[] pcm;
      if(data.sound!=null && buffers.TryGetValue(data.sound,out pcm)) {
        StopSound();
        player=new SoundPlayer(new MemoryStream(pcm,false));
        player.Load();
        player.Play();
      }
    }
    static void Read() {
      try {
        string line;
        var reader=new JavaScriptSerializer();
        while((line=In.ReadLine())!=null) {
          var msg=reader.Deserialize<Packet>(line);
          if(msg!=null) Post(()=>Dispatch(msg));
        }
      } catch(Exception e) {Status("dit:pipeClosed · 0x"+e.HResult.ToString("X8"));}
      finally { Post(()=>Application.ExitThread()); }
    }
    // This path creates in-memory WinRT objects without displaying anything or registering an identity.
    static int Probe() {
      BadgeLayer.Probe();
      // Exercise first registration without touching system settings in CI.
      if(!CanNotify(()=>NotificationSetting.Enabled) ||
         CanNotify(()=>NotificationSetting.DisabledForApplication) ||
         CanNotify(()=>NotificationSetting.DisabledForUser) ||
         CanNotify(()=>NotificationSetting.DisabledByGroupPolicy) ||
         !CanNotify(()=>{throw new System.Runtime.InteropServices.COMException("Missing",unchecked((int)0x80070490));}))
        throw new InvalidOperationException("Unexpected notification setting");
      try {
        CanNotify(()=>{throw new UnauthorizedAccessException();});
        throw new InvalidOperationException("Unexpected error suppressed");
      } catch(UnauthorizedAccessException) {}
      string line;
      var serializer=new JavaScriptSerializer();
      while((line=In.ReadLine())!=null) {
        var packet=serializer.Deserialize<Packet>(line);
        var toast=Parse(packet);
        if(!String.IsNullOrEmpty(packet.wave)) {
          using(var buffer=new MemoryStream(Convert.FromBase64String(packet.wave)))
          using(var sound=new SoundPlayer(buffer)) sound.Load();
        }
        Emit(new { type="probe",token=toast.Tag,group=toast.Group,xml=toast.Content.GetXml(),
          progress=packet.countdown>0?toast.Data.Values["seconds"]:"" });
      }
      return 0;
    }
    [STAThread]
    public static int Main(string[] args) {
      try {
        if(args.Length==1 && args[0]=="--probe")return Probe();
        if(args.Length>0 && (args[0]=="--open" || args[0]=="--activate")) {
          System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("dsh://open"){UseShellExecute=true});
          return 0;
        }
        bool created;
        using(var singleton=new Mutex(true,@"Local\DSH.InteractiveToast.47EF39E9",out created)) {
          if(!created){Status("dit:another");return 4;}
          if(args.Length==1 && args[0]=="--cleanup"){Identity.Cleanup();return 0;}
          if(args.Length!=2 || args[0]!="--host")return 2;
          Application.EnableVisualStyles();
          using(ui=new Control())
          using(shell=new Shell(Int32.Parse(args[1])))
          using(var identity=new Identity()) {
            ui.CreateControl();
            GC.KeepAlive(ui.Handle);
            identity.Register();
            notifier=ToastNotificationManager.CreateToastNotifier(Identity.Id);
            Status(CanNotify()?"dit:ready":"dit:disabled");
            new Thread(Read){IsBackground=true}.Start();
            Application.Run();
            foreach(var id in new List<string>(timers.Keys)) CancelTimer(id);
            StopSound();
            try {ToastNotificationManager.History.RemoveGroup(Group,Identity.Id);} catch {}
          }
        }
        return 0;
      } catch(Exception e) {Status("dit:winException · 0x"+e.HResult.ToString("X8"));return 1;}
    }
  }
}
