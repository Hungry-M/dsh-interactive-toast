using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Linq;
using System.Diagnostics;
using System.Windows.Forms;

namespace InteractiveToast {
  [ComImport,Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ITaskbarList3 {
    void HrInit();void AddTab();void DeleteTab();void ActivateTab();void SetActiveAlt();
    void MarkFullscreenWindow();void SetProgressValue();void SetProgressState();void RegisterTab();
    void UnregisterTab();void SetTabOrder();void SetTabActive();void ThumbBarAddButtons();
    void ThumbBarUpdateButtons();void ThumbBarSetImageList();
    void SetOverlayIcon(IntPtr hwnd,IntPtr icon,[MarshalAs(UnmanagedType.LPWStr)]string description);
  }

  sealed class Shell : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct FlashInfo { public uint size;public IntPtr hwnd;public uint flags,count,timeout; }
    [DllImport("user32.dll")]static extern bool DestroyIcon(IntPtr h);
    [DllImport("user32.dll")]static extern bool FlashWindowEx(ref FlashInfo info);
    [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")]static extern bool ShowWindowAsync(IntPtr hwnd,int cmd);
    [DllImport("user32.dll")]static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr hwnd);

    readonly int parent;
    readonly int sessionId;
    readonly NotifyIcon tray=new NotifyIcon();
    readonly Timer blink=new Timer { Interval=650 };
    Icon icon, latest;
    IntPtr lastWindow;
    int lastCount=-1;
    bool lastWait, bright=true, flashing;
    Packet current;
    public Shell(int owner) {
      parent=owner;
      using(var self=Process.GetCurrentProcess()) sessionId=self.SessionId;
      tray.Text=Identity.DisplayName;
      tray.MouseClick+=(s,e)=>{if(e.Button==MouseButtons.Left) Open(null);};
      blink.Tick+=(s,e)=>{bright=!bright;tray.Icon=bright?icon:Dim();};
    }
    Icon Dim() { return latest??(latest=Draw(-1,false)); }
    IntPtr Window() {
      IntPtr pick=IntPtr.Zero;
      var peers=Process.GetProcessesByName("DeepSeek Harness");
      foreach(var p in peers.OrderByDescending(p=>p.Id==parent)) using(p) {
        try {
          if(p.SessionId==sessionId && p.MainWindowHandle!=IntPtr.Zero && pick==IntPtr.Zero)
            pick=p.MainWindowHandle;
        } catch(InvalidOperationException) {}
      }
      return pick;
    }
    public void Raise() {
      var h=Window();
      if(h!=IntPtr.Zero && IsWindowVisible(h)) {
        if(IsIconic(h)) ShowWindowAsync(h,9);
        if(GetForegroundWindow()==h || SetForegroundWindow(h)) {
          Flash(false);
          return;
        }
      }
      // DSH owns window restoration and focus when Windows declines a direct raise.
      try {
        using(var launcher=Process.Start(new ProcessStartInfo("dsh://open"){UseShellExecute=true})) {}
        Flash(false);
      } catch { Flash(true); }
    }
    void Open(string id) {
      if(id==null) Raise();
      Bridge.Emit(new {type="tray",center=id==null,id=id});
    }
    public void Flash(bool on) {
      if(!on && !flashing) return;
      var h=Window();
      if(h==IntPtr.Zero || (on && GetForegroundWindow()==h))return;
      FlashInfo f=new FlashInfo{size=(uint)Marshal.SizeOf(typeof(FlashInfo)),hwnd=h,flags=on?14u:0u};
      FlashWindowEx(ref f);
      flashing=on;
    }
    static Icon Draw(int count,bool waiting) {
      if(count==0 && Identity.IconFile!=null) {
        try {return new Icon(Identity.IconFile,32,32);}
        catch(ArgumentException) {} catch(System.IO.IOException) {} catch(UnauthorizedAccessException) {}
      }
      using(var b=new Bitmap(48,48)) using(var g=Graphics.FromImage(b)) {
        g.SmoothingMode=SmoothingMode.AntiAlias;
        g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        using(var brush=new SolidBrush(count<0?Color.FromArgb(106,134,149):waiting?Color.FromArgb(185,79,15):Color.FromArgb(17,104,100))) g.FillEllipse(brush,1,1,46,46);
        using(var pen=new Pen(Color.White,2)) g.DrawEllipse(pen,1,1,46,46);
        string label=count<1?"N":count>99?"99+":count.ToString();
        using(var font=new Font("Segoe UI",label.Length==3?17:label.Length==2?23:29,FontStyle.Bold,GraphicsUnit.Pixel))
        using(var format=new StringFormat {Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center})
          g.DrawString(label,font,Brushes.White,new RectangleF(0,-1,48,48),format);
        var handle=b.GetHicon();
        try {using(var raw=Icon.FromHandle(handle)) return (Icon)raw.Clone();}
        finally {DestroyIcon(handle);}
      }
    }
    void Overlay(IntPtr hwnd, int count, bool waiting) {
      if(hwnd==IntPtr.Zero)return;
      object com=null;
      try {
        com=Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("56FDF344-FD6D-11D0-958A-006097C9A090")));
        var bar=(ITaskbarList3)com;
        bar.HrInit();
        bar.SetOverlayIcon(hwnd,count>0?icon.Handle:IntPtr.Zero,count+(current.lang=="en"?" chats need attention":" 个会话需要查看"));
      } catch(COMException) {Bridge.Status("dit:overlayError");}
      finally { if(com!=null) Marshal.ReleaseComObject(com); }
    }
    void AddGroup(ContextMenuStrip menu,string label,Func<Row,bool> predicate) {
      var group=current.items.Where(predicate).Take(10).ToArray();
      if(group.Length==0)return;
      menu.Items.Add(new ToolStripSeparator());
      menu.Items.Add(new ToolStripMenuItem(label){Enabled=false});
      foreach(var row in group) {
        var title=row.title??"";
        var item=new ToolStripMenuItem(Shorten(title,35).Replace("&","&&"));
        item.ToolTipText=title;
        item.Click+=(s,e)=>Open(row.id);
        menu.Items.Add(item);
      }
    }
    void Menu() {
      var previous=tray.ContextMenuStrip;
      if(previous!=null && previous.Visible) return;
      var menu=new ContextMenuStrip {ShowImageMargin=false};
      bool en=current.lang=="en";
      menu.Items.Add(en?"Open activity center":"打开活动中心",null,(s,e)=>Open(null));
      AddGroup(menu,en?"Needs input":"等你处理",r=>r.waiting);
      AddGroup(menu,en?"Running":"正在运行",r=>r.running&&!r.waiting);
      AddGroup(menu,en?"Unread":"未读",r=>r.unread&&!r.waiting);
      AddGroup(menu,en?"Pinned":"置顶",r=>r.pinned);
      AddGroup(menu,en?"Recent":"最近",r=>true);
      tray.ContextMenuStrip=menu;
      if(previous!=null)previous.Dispose();
    }
    static string Shorten(string value,int limit) {
      if(value.Length<=limit)return value;
      int keep=limit-1;
      if(Char.IsHighSurrogate(value[keep-1]))keep--;
      return value.Substring(0,keep)+"…";
    }
    public void State(Packet packet) {
      bool languageChanged=current==null || current.lang!=packet.lang;
      current=packet;
      var hwnd=Window();
      if(packet.stopFlash) Flash(false);
      var waiting=packet.waiting>0;
      if(hwnd!=lastWindow || packet.count!=lastCount || waiting!=lastWait || languageChanged) {
        Icon old=icon;
        icon=Draw(packet.count,waiting);
        tray.Icon=icon;
        if(packet.count>0 || lastCount>0) Overlay(hwnd,packet.count,waiting);
        if(old!=null)old.Dispose();
        lastWindow=hwnd;lastCount=packet.count;lastWait=waiting;
      }
      var tip=Identity.DisplayName+(packet.lang=="en"
        ?" · "+packet.waiting+" waiting · "+packet.total+" to review"
        :" · 待操作 "+packet.waiting+" · 共 "+packet.total+" 个会话需查看");
      foreach(var row in packet.items.Where(r=>!r.muted&&(r.unread||r.waiting)).OrderByDescending(r=>r.waiting).Take(2))
        tip+="\n"+(row.waiting?"• ":"· ")+Shorten(row.title,16);
      tray.Text=Shorten(tip,63);
      if(packet.tray) Menu();
      tray.Visible=packet.tray;
      blink.Enabled=packet.tray && packet.blink;
      if(!blink.Enabled){bright=true;tray.Icon=icon;}
    }
    public void Dispose() {
      blink.Dispose();
      Flash(false);
      if(lastCount>0) Overlay(lastWindow,0,false);
      tray.Visible=false;
      if(tray.ContextMenuStrip!=null)tray.ContextMenuStrip.Dispose();
      tray.Dispose();
      if(icon!=null) icon.Dispose();
      if(latest!=null) latest.Dispose();
    }
  }
}
