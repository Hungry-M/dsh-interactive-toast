using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
#if TASKBAR_UIA
using Accessibility;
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
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out Point point);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd,int cmd);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd,int flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int width,int height,int flags);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid,ref ThreadInfo info);
    [StructLayout(LayoutKind.Sequential)]
    struct ThreadInfo { public int size,flags; public IntPtr active,focus,capture,menu,move,caret; public Bounds rect; }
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
    long heartbeat, retry, nextSearch, nextRefresh, fastUntil;
    long missingSince=-1;
    IntPtr foreground;
    int generation;
    bool parked, searching;
    IntPtr observedShell,observedList;
    long nextListCheck;
    Point? press;
    bool dragging, yielding;
    Hit covered;
    Point? onBar;
    Rectangle position;
    sealed class Hit {
      public IntPtr shell;
      public Rectangle area,bar;
      public long at;
    }
    Hit hit;
    public BadgeLayer() {timer.Tick+=(s,e)=>Refresh();}
    // Keep only the last in-bar point. No hooks, key state or motion history.
    internal static bool Motion(Rectangle bar,Point p,ref Point? previous) {
      if(!bar.Contains(p)) {previous=null;return false;}
      bool moved=previous!=p;
      previous=p;
      return moved;
    }
    internal static bool OnScreen(Rectangle bar,Rectangle display) {
      return bar.Width>0 && bar.Height>0 && display.Contains(bar);
    }
    void Forget() {
      generation++;
      missingSince=-1;
      hit=covered=null;
      onBar=null;
      fastUntil=nextSearch=nextRefresh=readySince=0;
    }
    // An auto-hidden or covered taskbar has no visible button to decorate.
    // Keep the renderer choice and revalidate the button before resuming.
    void Park(long now,Hit blocked) {
      if(!parked) {
        Hide();
        Forget();
        parked=true;
      }
      covered=blocked;
      firstAttempt=now;
      if(!probeOnly)Report(true);
    }
    void Report(bool ready) {
      if(reported==ready)return;
      reported=ready;
      Bridge.Emit(new {type="badge",ticket=ticket,ready=ready});
    }
    void Stop() {
      Hide();
      timer.Stop();
      Forget();
      parked=false;
    }
    void Unavailable() {
      bool wasVisible=painted!=0;
      Hide();
      readySince=0;
      if(probeOnly || (!wasVisible && clock.ElapsedMilliseconds-firstAttempt<(searching?1500:600)))return;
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
      if(timer.Interval!=120)timer.Interval=120;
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
    internal static bool VisibleButton(Rectangle b,int role,int state) {
      // ROLE_SYSTEM_PUSHBUTTON, STATE_SYSTEM_INVISIBLE and STATE_SYSTEM_OFFSCREEN.
      return role==43 && (state&0x18000)==0 && b.Width>0 && b.Height>0;
    }
    internal static bool Retrying(long now,long since) {
      return since>=0 && now-since<360;
    }
    // The classic task list spans multiple rows when the page control is
    // visible. Its off-page buttons may still report normal MSAA states.
    internal static bool Paged(Rectangle list,Rectangle bar) {
      return list.Width>0 && bar.Height>0 && list.Height>bar.Height+2;
    }
    static IntPtr TaskList(IntPtr shell) {
      var rebar=FindWindowEx(shell,IntPtr.Zero,"ReBarWindow32",null);
      if(rebar==IntPtr.Zero)return IntPtr.Zero;
      var host=FindWindowEx(rebar,IntPtr.Zero,"MSTaskSwWClass",null);
      return FindWindowEx(host==IntPtr.Zero?rebar:host,IntPtr.Zero,"MSTaskListWClass",null);
    }
    // Only compare movement while Explorer owns capture. An ordinary click
    // does not change the renderer. Keep the latch until capture ends.
    internal static bool Drag(bool captured,Point p,int threshold,ref Point? first,ref bool active) {
      if(!captured) {first=null;active=false;return false;}
      if(!first.HasValue)first=p;
      if(Math.Abs(p.X-first.Value.X)>=threshold || Math.Abs(p.Y-first.Value.Y)>=threshold)active=true;
      return active;
    }
    bool ShellOwnsPlacement(IntPtr shell,Rectangle bar,long now) {
      if(observedShell!=shell || now>=nextListCheck) {
        observedShell=shell;
        observedList=TaskList(shell);
        nextListCheck=now+1000;
      }
      Bounds b;
      if(observedList==IntPtr.Zero || !GetWindowRect(observedList,out b)) {
        press=null;dragging=false;
        return false;
      }
      if(Paged(Rectangle.FromLTRB(b.left,b.top,b.right,b.bottom),bar))return true;
      Point p;
      if(!GetPhysicalCursorPos(out p) || (!press.HasValue && !bar.Contains(p)))return false;
      uint pid;
      uint tid=GetWindowThreadProcessId(observedList,out pid);
      var info=new ThreadInfo{size=Marshal.SizeOf(typeof(ThreadInfo))};
      bool captured=tid!=0 && GetGUIThreadInfo(tid,ref info) && info.capture==observedList;
      return Drag(captured,p,Math.Max(4,bar.Height/12),ref press,ref dragging);
    }
    void YieldToShell(long now) {
      if(!yielding) {
        Hide();
        Forget();
        yielding=true;
      }
      readySince=0;
      firstAttempt=now;
      if(!probeOnly) {
        timer.Stop();
        Report(false);
      }
    }
#if TASKBAR_UIA
    [DllImport("oleacc.dll")]
    static extern int AccessibleObjectFromWindow(IntPtr h,uint objectId,ref Guid iid,
      [MarshalAs(UnmanagedType.Interface)]out IAccessible result);
    // The classic Explorer task list uses indexed MSAA children. Reorders
    // reuse an index, so validate the current name on both sides of the read.
    IAccessible classic;
    IntPtr classicList;
    int index;
    long lastClassic=-1000;
    static Rectangle ReadClassic(IAccessible list,int i) {
      if(!Match("",list.get_accName(i)))return Rectangle.Empty;
      int x,y,w,h;
      list.accLocation(out x,out y,out w,out h,i);
      var b=new Rectangle(x,y,w,h);
      if(!VisibleButton(b,Convert.ToInt32(list.get_accRole(i)),Convert.ToInt32(list.get_accState(i))))
        return Rectangle.Empty;
      return Match("",list.get_accName(i))?b:Rectangle.Empty;
    }
    Rectangle ClassicButton(IntPtr list) {
      if(classic==null || classicList!=list) {
        Guid iid=typeof(IAccessible).GUID;
        if(AccessibleObjectFromWindow(list,0xfffffffc,ref iid,out classic)!=0 || classic==null)
          return Rectangle.Empty;
        classicList=list;
        index=0;
      }
      int n=classic.accChildCount;
      if(n<=0 || n>512)return Rectangle.Empty;
      if(index>0 && index<=n) {
        var cached=ReadClassic(classic,index);
        if(!cached.IsEmpty)return cached;
      }
      for(int i=1;i<=n;i++) {
        var found=ReadClassic(classic,i);
        if(!found.IsEmpty){index=i;return found;}
      }
      return Rectangle.Empty;
    }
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
      var list=TaskList(shell);
      if(list!=IntPtr.Zero) {
        try {
          var rect=ClassicButton(list);
          if(!rect.IsEmpty){lastClassic=clock.ElapsedMilliseconds;return rect;}
        } catch {classic=null;index=0;}
        // During a reorder the old slot may disappear a frame before the
        // replacement is published. Retry the list before walking UIA.
        if(clock.ElapsedMilliseconds-lastClassic<320)return Rectangle.Empty;
      }
      if(last!=null && shell==lastShell) {
        var cached=Read(last);
        if(!cached.IsEmpty)return cached;
      }
      last=null;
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
    void Find(IntPtr shell,Rectangle bar,long now) {
#if TASKBAR_UIA
      if(searching)return;
      int version=generation;
      searching=true;
      nextSearch=now+(now<fastUntil?16:hit==null?950:680);
      ThreadPool.QueueUserWorkItem(delegate {
        IntPtr old=IntPtr.Zero;
        Rectangle area=Rectangle.Empty;
        try {
          old=SetThreadDpiAwarenessContext(new IntPtr(-4));
          if(old!=IntPtr.Zero && !BadgesDisabled())
            area=Layout(Locate(shell),bar,(int)GetDpiForWindow(shell));
        } catch {last=null;}
        finally {
          if(old!=IntPtr.Zero)SetThreadDpiAwarenessContext(old);
          bool direct=lastClassic>=now;
          // Only the UI thread changes placement state. Ignore late results
          // from before a stop, a taskbar move, or an occlusion.
          Bridge.Post(delegate {
            searching=false;
            if(!timer.Enabled || generation!=version)return;
            long done=clock.ElapsedMilliseconds;
            if(area.IsEmpty && (painted!=0 || missingSince>=0)) {
              if(missingSince<0)missingSince=done;
              if(Retrying(done,missingSince)) {
                nextSearch=done+12;
                if(done-missingSince>=48) {
                  Hide();
                  hit=null;
                  timer.Interval=16;
                }
                return;
              }
            }
            missingSince=-1;
            if(!area.IsEmpty && hit!=null && hit.area!=area)fastUntil=done+520;
            hit=area.IsEmpty?null:new Hit{area=area,bar=bar,shell=shell,at=done};
            if(hit!=null)nextSearch=Math.Min(nextSearch,now+(done<fastUntil?16:direct?180:680));
            nextRefresh=0;
            Refresh();
          });
        }
      });
#endif
    }
    static bool Exposed(IntPtr shell,Rectangle a) {
      return GetAncestor(WindowFromPoint(new Point(a.Left+a.Width/2,a.Top+a.Height/2)),Root)==shell &&
        GetAncestor(WindowFromPoint(a.Location),Root)==shell &&
        GetAncestor(WindowFromPoint(new Point(a.Right-1,a.Bottom-1)),Root)==shell;
    }
    void Refresh() {
      long now=clock.ElapsedMilliseconds;
      if(now-heartbeat>35000){Stop();return;}
      if(now<retry || (!probeOnly && now<waitForFade))return;
      IntPtr old=IntPtr.Zero;
      try {
        old=SetThreadDpiAwarenessContext(new IntPtr(-4));
        var shell=hit==null?FindWindow("Shell_TrayWnd",null):hit.shell;
        Bounds b;
        if(old==IntPtr.Zero || shell==IntPtr.Zero || !IsWindowVisible(shell) ||
           !GetWindowRect(shell,out b)) {Forget();Unavailable();return;}
        var bar=Rectangle.FromLTRB(b.left,b.top,b.right,b.bottom);
        if(!OnScreen(bar,new Rectangle(0,0,GetSystemMetrics(0),GetSystemMetrics(1)))) {
          Park(now,null);return;
        }
        if(ShellOwnsPlacement(shell,bar,now)) {
          YieldToShell(now);return;
        }
        yielding=false;
        if(covered!=null && covered.shell==shell && covered.bar==bar &&
           !Exposed(shell,covered.area)) {
          // A menu may stay over the old slot while the button moves.
          // A fully covered bar needs no UIA scans.
          if(now-covered.at<1000 ||
             (GetAncestor(WindowFromPoint(new Point(bar.Left+1,bar.Top+bar.Height/2)),Root)!=shell &&
              GetAncestor(WindowFromPoint(new Point(bar.Right-2,bar.Top+bar.Height/2)),Root)!=shell))return;
        }
        if(parked || (hit!=null && hit.bar!=bar)) {
          Hide();
          Forget();
          parked=false;
          firstAttempt=now;
        }
        Point p;
        if(painted!=0 && GetPhysicalCursorPos(out p) && Motion(bar,p,ref onBar)) {
          nextSearch=Math.Min(nextSearch,now+16);
          fastUntil=now+520;
        }
        if(now>=nextSearch)Find(shell,bar,now);
        var t=hit;
        if(t==null && Retrying(now,missingSince))return;
        if(t==null || now-t.at>1050){Unavailable();return;}
        var front=GetForegroundWindow();
        if(painted==count && now<nextRefresh && foreground==front &&
           GetWindow(shell,Previous)==Handle)return;
        foreground=front;
        nextRefresh=now+120;
        Rectangle a=t.area;
        if(!Exposed(shell,a)){t.at=now;Park(now,t);return;}
        if(probeOnly) {
          // Only request a switch back after Explorer has settled. Continue
          // to hold off painting until the client confirms native clear.
          if(readySince==0 || position!=a)readySince=now;
          position=a;
          if(now-readySince>=650)Report(true);
          return;
        }
        if(paintedShell!=t.shell || Handle==IntPtr.Zero) {
          Hide();
          CreateHandle(new CreateParams{Style=unchecked((int)0x80000000),
            ExStyle=Layered|Transparent|ToolWindow|NoActivate,X=a.X,Y=a.Y,Width=a.Width,Height=a.Height});
        }
        // UpdateLayeredWindow moves the existing disc without creating a new HWND.
        if(painted!=count || position!=a) {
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
      Point? previous=null;
      Point? down=null;bool drag=false;
      if(!Paged(new Rectangle(200,900,1500,162),bar) ||
         !Paged(new Rectangle(200,818,1500,162),bar) ||
         Paged(new Rectangle(200,900,1500,80),bar) ||
         Drag(true,new Point(150,930),6,ref down,ref drag) ||
         Drag(true,new Point(151,930),6,ref down,ref drag) ||
         !Drag(true,new Point(196,930),6,ref down,ref drag) ||
         !Drag(true,new Point(150,930),6,ref down,ref drag) ||
         Drag(false,new Point(197,930),6,ref down,ref drag) || down.HasValue)
        throw new InvalidOperationException("Unexpected page or drag handoff");
      if(!VisibleButton(button,43,0x100000) || VisibleButton(Rectangle.Empty,43,0) ||
         VisibleButton(button,43,0x8000) || VisibleButton(button,43,0x10000) ||
         VisibleButton(button,9,0) || Retrying(5,-1) || !Retrying(359,0) || Retrying(360,0) ||
         !OnScreen(bar,new Rectangle(0,0,1800,980)) ||
         OnScreen(new Rectangle(0,978,1800,80),new Rectangle(0,0,1800,980)) ||
         !Motion(bar,new Point(50,910),ref previous) ||
         Motion(bar,new Point(50,910),ref previous) ||
         !Motion(bar,new Point(150,910),ref previous) ||
         Motion(bar,new Point(200,400),ref previous) || previous.HasValue ||
         Layout(button,bar,192)!=new Rectangle(345,936,32,32) ||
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
