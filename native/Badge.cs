using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
#if TASKBAR_UIA
using System.Windows.Automation;
#endif

namespace InteractiveToast {
  // Draw at display resolution on the verified DSH task button. The browser
  // owns the native fallback and explicitly hands back control before drawing.
  sealed class BadgeLayer : NativeWindow, IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct Blend { public byte operation,flags,opacity,alpha; }
    [StructLayout(LayoutKind.Sequential)]
    struct Bounds { public int left,top,right,bottom; }
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string cls,string name);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent,IntPtr prev,string cls,string name);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd,out Bounds rect);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd,int cmd);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,int flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int width,int height,int flags);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr hwnd,IntPtr dest,
      ref Point to,ref Size size,IntPtr src,ref Point origin,int key,ref Blend blend,int flags);

    const int Layered=0x80000, Transparent=0x20, ToolWindow=0x80, NoActivate=0x08000000;
    const int KeepSize=1, KeepLocation=2, DontActivate=16, Show=64, NoOwnerZOrder=512;
    const int Previous=3, Root=2;
    readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer{Interval=120};
    readonly Stopwatch clock=Stopwatch.StartNew();
    int count, painted, ticket;
    bool probeOnly;
    bool? reported;
    long firstAttempt, readySince, waitForFade;
    IntPtr paintedShell;
    long heartbeat, retry, nextSearch, nextRefresh;
    Rectangle position;
    sealed class Hit {
      public IntPtr shell;
      public Rectangle area;
      public long at;
    }
    volatile Hit hit;
    volatile bool searching;
    public BadgeLayer() {timer.Tick+=(s,e)=>Tick();}
    void Tick() {
      // Explorer can bring the taskbar above the disc between two layout
      // checks. Only re-check Z order at frame cadence while a number is
      // visible. Do not run UI Automation or repaint at that frequency.
      if(painted!=0 && clock.ElapsedMilliseconds<nextRefresh &&
         GetWindow(paintedShell,Previous)==Handle)return;
      Refresh();
    }
    void Report(bool ready) {
      if(reported==ready)return;
      reported=ready;
      Bridge.Emit(new {type="badge",ticket=ticket,ready=ready});
    }
    void Stop() {
      Hide();
      timer.Stop();
      hit=null;
    }
    void Unavailable() {
      bool wasVisible=painted!=0;
      Hide();
      readySince=0;
      if(probeOnly || (!wasVisible && clock.ElapsedMilliseconds-firstAttempt<600))return;
      // Latch the failure. A new probe ticket is required before recovery.
      timer.Stop();
      Report(false);
    }
    public void Update(Packet data) {
      long now=heartbeat=clock.ElapsedMilliseconds;
      if(ticket==data.badgeTicket && timer.Enabled)return;
      if(probeOnly && !data.probeOnly)waitForFade=now+650;
      ticket=data.badgeTicket;
      count=data.sharpCount;
      probeOnly=data.probeOnly;
      reported=null;
      readySince=retry=nextSearch=0;
      firstAttempt=Math.Max(now,waitForFade);
      if(count<=0) {
        Stop();
        if(data.stopBadge)Report(false);
        return;
      }
#if TASKBAR_UIA
      if(probeOnly)Hide();
      timer.Start();
      Refresh();
#else
      if(!probeOnly)Report(false);
#endif
    }
    public void Dispose() {
      Stop();
      timer.Dispose();
    }
    void Hide() {
      if(Handle!=IntPtr.Zero) DestroyHandle();
      painted=0;
      if(timer.Enabled && timer.Interval!=120)timer.Interval=120;
    }
    protected override void WndProc(ref Message m) {
      if(m.Msg==0x84) {m.Result=new IntPtr(-1);return;} // HTTRANSPARENT
      if(m.Msg==0x21) {m.Result=new IntPtr(3);return;} // MA_NOACTIVATE
      base.WndProc(ref m);
    }
    internal static Rectangle Layout(Rectangle button,Rectangle bar,int dpi) {
      if(dpi<=96 || dpi>480 || !bar.Contains(button) || bar.Width<=bar.Height)return Rectangle.Empty;
      // Restrict to centered, icon-only horizontal taskbar layouts. Explorer
      // includes a one-pixel border on both sides of some Windows 10 buttons.
      double scale=dpi/96.0;
      if(button.Width<36*scale || button.Width>52*scale || button.Height<36*scale ||
         button.Height>52*scale || bar.Height>56*scale)return Rectangle.Empty;
      int side=(int)Math.Round(16*scale), shift=(int)Math.Round(6*scale);
      return new Rectangle(button.X+button.Width/2+shift-side/2,
                           button.Y+button.Height/2+shift-side/2,side,side);
    }
    internal static bool Match(string id,string name) {
      if(String.Equals(id,"Appid: com.deepseek.dsh",StringComparison.OrdinalIgnoreCase) ||
         String.Equals(id,"com.deepseek.dsh",StringComparison.OrdinalIgnoreCase))return true;
      if(!String.IsNullOrEmpty(id))return false;
      return name=="DeepSeek Harness - 1 个运行窗口" || name=="DeepSeek Harness - 1 running window";
    }
#if TASKBAR_UIA
    long checkSettings;
    bool disabled;
    bool BadgesDisabled() {
      long now=clock.ElapsedMilliseconds;
      if(now<checkSettings)return disabled;
      const string key=@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
      disabled=Object.Equals(Microsoft.Win32.Registry.GetValue(key,"TaskbarBadges",1),0) ||
        Object.Equals(Microsoft.Win32.Registry.GetValue(key,"TaskbarSmallIcons",0),1);
      checkSettings=now+5000;
      return disabled;
    }
    AutomationElement last;
    IntPtr lastShell;
    Rectangle Locate(IntPtr shell) {
      if(last!=null && shell==lastShell) {
        var cached=Read(last);
        if(!cached.IsEmpty)return cached;
      }
      last=null;
      var rebar=FindWindowEx(shell,IntPtr.Zero,"ReBarWindow32",null);
      var list=rebar==IntPtr.Zero?IntPtr.Zero:FindWindowEx(rebar,IntPtr.Zero,"MSTaskListWClass",null);
      var root=AutomationElement.FromHandle(list==IntPtr.Zero?shell:list);
      var buttons=root.FindAll(list==IntPtr.Zero?TreeScope.Descendants:TreeScope.Children,
          new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button));
      foreach(AutomationElement e in buttons) {
        var rect=Read(e);
        if(rect.IsEmpty)continue;
        last=e;lastShell=shell;
        return rect;
      }
      return Rectangle.Empty;
    }
    static Rectangle Read(AutomationElement e) {
      var info=e.Current;
      var id=info.AutomationId;
      if(!Match(id,String.IsNullOrEmpty(id)?info.Name:null) || info.IsOffscreen)return Rectangle.Empty;
      var b=info.BoundingRectangle;
      if(b.IsEmpty)return Rectangle.Empty;
      return new Rectangle((int)b.X,(int)b.Y,(int)b.Width,(int)b.Height);
    }
#endif
    // UI Automation runs on a worker. A slow or unavailable Explorer can
    // never block notification activation or leave a stale layer on screen.
    void Find() {
#if TASKBAR_UIA
      if(searching)return;
      searching=true;
      ThreadPool.QueueUserWorkItem(delegate {
        IntPtr old=IntPtr.Zero;
        try {
          old=SetThreadDpiAwarenessContext(new IntPtr(-4));
          var shell=FindWindow("Shell_TrayWnd",null);
          Bounds b;
          if(old==IntPtr.Zero || shell==IntPtr.Zero || !IsWindowVisible(shell) ||
             !GetWindowRect(shell,out b)) {hit=null;return;}
          if(BadgesDisabled()) {hit=null;return;}
          var bar=Rectangle.FromLTRB(b.left,b.top,b.right,b.bottom);
          var area=Layout(Locate(shell),bar,(int)GetDpiForWindow(shell));
          hit=area.IsEmpty?null:new Hit{area=area,shell=shell,at=clock.ElapsedMilliseconds};
        } catch {last=null;hit=null;}
        finally {
          if(old!=IntPtr.Zero)SetThreadDpiAwarenessContext(old);
          searching=false;
        }
      });
#endif
    }

    void Refresh() {
      long now=clock.ElapsedMilliseconds;
      nextRefresh=now+120;
      if(now-heartbeat>35000){Stop();return;}
      if(now<retry || (!probeOnly && now<waitForFade))return;
      IntPtr old=IntPtr.Zero;
      try {
        if(now>=nextSearch) {
          Find();
          nextSearch=now+(hit==null && nextSearch!=0?950:320);
        }
        var t=hit;
        if(t==null || now-t.at>750){Unavailable();return;}
        old=SetThreadDpiAwarenessContext(new IntPtr(-4));
        Rectangle a=t.area;
        var task=WindowFromPoint(new Point(a.Left+a.Width/2,a.Top+a.Height/2));
        if(old==IntPtr.Zero || task==IntPtr.Zero || GetAncestor(task,Root)!=t.shell ||
           GetAncestor(WindowFromPoint(a.Location),Root)!=t.shell ||
           GetAncestor(WindowFromPoint(new Point(a.Right-1,a.Bottom-1)),Root)!=t.shell) {
          Unavailable();return;
        }
        if(probeOnly) {
          // Only request a switch back after Explorer has settled. Continue
          // to hold off painting until the client confirms native clear.
          if(readySince==0 || position!=a)readySince=now;
          position=a;
          if(now-readySince>=650)Report(true);
          return;
        }
        if(position!=a || paintedShell!=t.shell || Handle==IntPtr.Zero) {
          Hide();
          CreateHandle(new CreateParams{Style=unchecked((int)0x80000000),
            ExStyle=Layered|Transparent|ToolWindow|NoActivate,X=a.X,Y=a.Y,Width=a.Width,Height=a.Height});
        }
        // Replace the bitmap in place when only the number changes.
        if(painted!=count) {
          Paint(a,count);
          position=a;
          paintedShell=t.shell;
          painted=count;
        }
        // Stay immediately above Explorer, behind menus and other topmost windows.
        var above=GetWindow(t.shell,Previous);
        if(above==Handle && !IsWindowVisible(Handle))above=GetWindow(Handle,Previous);
        if(above!=Handle && !SetWindowPos(Handle,above==IntPtr.Zero?new IntPtr(-1):above,0,0,0,0,
          KeepSize|KeepLocation|DontActivate|NoOwnerZOrder|Show)) {Unavailable();return;}
        if(!IsWindowVisible(Handle)){Unavailable();return;}
        if(timer.Interval!=16)timer.Interval=16;
        Report(true);
      } catch {Unavailable();retry=now+500;}
      finally {if(old!=IntPtr.Zero) SetThreadDpiAwarenessContext(old);}
    }
    internal static Bitmap Draw(int side,int n) {
      var bitmap=new Bitmap(side,side,PixelFormat.Format32bppPArgb);
      using(var g=Graphics.FromImage(bitmap))
      using(var bg=new SolidBrush(Color.FromArgb(38,37,45)))
      using(var face=new FontFamily("Segoe UI"))
      using(var glyph=new GraphicsPath())
      using(var move=new Matrix()) {
        g.SmoothingMode=SmoothingMode.AntiAlias;
        g.PixelOffsetMode=PixelOffsetMode.Half;
        g.FillEllipse(bg,0,0,side,side);
        string text=n>99?"99+":n.ToString(System.Globalization.CultureInfo.InvariantCulture);
        glyph.AddString(text,face,(int)FontStyle.Regular,side,new PointF(),StringFormat.GenericTypographic);
        var b=glyph.GetBounds();
        float width=text.Length==2?.71f:.79f;
        float k=Math.Min(side*.625f/b.Height,side*width/b.Width);
        // Snap the right edge of the narrow stem to a physical pixel.
        float kx=n==1?k*1.15f:k;
        float left=(side-b.Width*kx)/2f;
        if(n==1)left=(float)Math.Ceiling(left+b.Width*kx)-b.Width*kx;
        move.Translate(left-b.Left*kx,(side-b.Height*k)/2f-b.Top*k);
        move.Scale(kx,k);
        glyph.Transform(move);
        g.FillPath(Brushes.White,glyph);
      }
      return bitmap;
    }
    internal static void Probe() {
      var bar=new Rectangle(0,900,1800,80);
      var button=new Rectangle(300,900,98,80);
      if(Layout(button,bar,192)!=new Rectangle(345,936,32,32) ||
         !Layout(button,bar,96).IsEmpty ||
         !Layout(new Rectangle(0,900,240,80),bar,192).IsEmpty ||
         !Layout(new Rectangle(-30,900,98,80),bar,192).IsEmpty ||
         !Match("Appid: com.deepseek.dsh","") ||
         !Match("","DeepSeek Harness - 1 个运行窗口") ||
         Match("unrelated","DeepSeek Harness - 1 running window") ||
         Match("","DeepSeek Harness - pinned"))
        throw new InvalidOperationException("Unexpected task button match or badge position");
      foreach(int side in new[]{20,24,28,32,40,48}) {
        foreach(int n in new[]{1,2,24,99,100})using(var image=Draw(side,n)) {
          int white=0;
          for(int y=0;y<side;y++)for(int x=0;x<side;x++) {
            var pixel=image.GetPixel(x,y);
            if(pixel.A==255 && pixel.R>165)white++;
          }
          if(image.GetPixel(0,0).A!=0 || white<3)
            throw new InvalidOperationException("Badge rendering failed");
          if(side==32 && n==1) {
            int solid=0;
            for(int x=0;x<side;x++) if(image.GetPixel(x,16).R==255)solid++;
            if(solid<2)throw new InvalidOperationException("Badge stem lost contrast");
          }
        }
      }
    }
    void Paint(Rectangle area,int n) {
      using(var bitmap=Draw(area.Width,n)) {
        var pixels=bitmap.GetHbitmap(Color.FromArgb(0));
        var dc=CreateCompatibleDC(IntPtr.Zero);
        var old=SelectObject(dc,pixels);
        try {
          var at=area.Location;
          var size=area.Size;
          var origin=Point.Empty;
          var blend=new Blend{opacity=255,alpha=1};
          if(!UpdateLayeredWindow(Handle,IntPtr.Zero,ref at,ref size,dc,ref origin,0,ref blend,2))
            throw new InvalidOperationException();
        } finally {
          SelectObject(dc,old);
          DeleteDC(dc);
          DeleteObject(pixels);
        }
      }
    }
  }
}
