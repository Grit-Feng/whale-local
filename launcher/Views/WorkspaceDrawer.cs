#nullable enable annotations
using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Shapes;

namespace WhaleLauncher.Views;

/// <summary>The one shell for workspace drawers. Business views supply body/actions and lifecycle only.</summary>
public sealed class WorkspaceDrawer : Border
{
    public TextBlock Heading { get; }=SkillUi.Text("","H2");
    public TextBlock Subtitle { get; }=SkillUi.Text("");
    public StackPanel HeaderExtra { get; }=new();
    public ContentControl Body { get; }=new();
    public StackPanel Actions { get; }=new(){Orientation=Orientation.Horizontal};
    public TextBlock Status { get; }=SkillUi.Text("");
    public Button CancelButton { get; }
    public Button CloseButton { get; }
    public Func<bool>? Busy { get; set; }
    public Action? DeactivateContent { get; set; }
    public event Action? CloseRequested;
    public bool IsBusy=>Busy?.Invoke()==true;
    public WorkspaceDrawer(string title="",string subtitle="")
    {
        Padding=new Thickness(24);BorderThickness=new Thickness(1,0,0,0);SetResourceReference(BackgroundProperty,"CardBg");SetResourceReference(BorderBrushProperty,"Line");SetResourceReference(TextElement.ForegroundProperty,"Text");UseLayoutRounding=true;
        var layout=new Grid();Child=layout;layout.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});layout.RowDefinitions.Add(new RowDefinition{Height=new GridLength(1,GridUnitType.Star)});layout.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});
        var header=new StackPanel{Margin=new Thickness(0,0,0,20)};var top=new DockPanel();header.Children.Add(top);
        CloseButton=new Button{Width=32,Height=32,MinWidth=32,MinHeight=32,Padding=new Thickness(7),Margin=new Thickness(12,0,0,0),ToolTip="关闭",FocusVisualStyle=null};CloseButton.SetResourceReference(StyleProperty,"Ghost");
        var cross=new Path{Data=Geometry.Parse("M2 2L14 14 M14 2L2 14"),StrokeThickness=1.7,Width=14,Height=14,Stretch=Stretch.Uniform};cross.SetResourceReference(Shape.StrokeProperty,"Muted");CloseButton.Content=cross;System.Windows.Automation.AutomationProperties.SetName(CloseButton,"关闭抽屉");CloseButton.Click+=(_,_)=>RequestClose();DockPanel.SetDock(CloseButton,Dock.Right);top.Children.Add(CloseButton);
        var titles=new StackPanel();Heading.Text=title;Subtitle.Text=subtitle;Subtitle.Margin=new Thickness(0,6,0,0);titles.Children.Add(Heading);titles.Children.Add(Subtitle);top.Children.Add(titles);header.Children.Add(HeaderExtra);layout.Children.Add(header);
        var scroll=SkillUi.Scroll(Body);Grid.SetRow(scroll,1);layout.Children.Add(scroll);
        var footer=new StackPanel{Margin=new Thickness(0,16,0,0)};Grid.SetRow(footer,2);layout.Children.Add(footer);Status.TextWrapping=TextWrapping.Wrap;Status.Margin=new Thickness(0,0,0,10);Status.Visibility=Visibility.Collapsed;footer.Children.Add(Status);footer.Children.Add(Actions);
        Status.LayoutUpdated+=(_,_)=>{var visibility=string.IsNullOrEmpty(Status.Text)?Visibility.Collapsed:Visibility.Visible;if(Status.Visibility!=visibility)Status.Visibility=visibility;};Subtitle.LayoutUpdated+=(_,_)=>{var visibility=string.IsNullOrEmpty(Subtitle.Text)?Visibility.Collapsed:Visibility.Visible;if(Subtitle.Visibility!=visibility)Subtitle.Visibility=visibility;};
        CancelButton=SkillUi.Button("取消",()=>RequestClose());SetActions();
    }
    public void SetActions(params Button[] buttons)
    {
        Actions.Children.Clear();Add(CancelButton);foreach(var button in buttons)Add(button);
        void Add(Button b){if(b.Parent is Panel old)old.Children.Remove(b);b.Margin=new Thickness(Actions.Children.Count==0?0:10,0,0,0);Actions.Children.Add(b);}
    }
    public bool RequestClose()
    {
        if(IsBusy){Status.Text="操作进行中，请等待结果后再关闭。";return false;}
        DeactivateContent?.Invoke();CloseRequested?.Invoke();return true;
    }
}

/// <summary>Must be the entire right workspace, outside page margins and above local tabs.</summary>
public sealed class DrawerHost : Grid
{
    public ContentControl Workspace { get; }=new();
    readonly ContentControl overlay=new(){HorizontalAlignment=HorizontalAlignment.Right,VerticalAlignment=VerticalAlignment.Stretch,Visibility=Visibility.Collapsed};
    public WorkspaceDrawer? Frame { get; private set; }
    public FrameworkElement? View=>overlay.Content as FrameworkElement;
    public bool CanClose=>Frame?.IsBusy!=true;
    IInputElement? previousFocus;Action? closeHandler;
    public DrawerHost(){Children.Add(Workspace);Children.Add(overlay);SizeChanged+=(_,_)=>overlay.Width=Math.Min(530,Math.Max(0,ActualWidth));Unloaded+=(_,_)=>{if(CanClose)Dismiss();};PreviewKeyDown+=(_,e)=>{if(e.Key==Key.Escape&&Frame!=null){Dismiss();e.Handled=true;}};}
    public bool Show(FrameworkElement view,WorkspaceDrawer frame)
    {
        if(!CanClose)return false;if(Frame==null)previousFocus=Keyboard.FocusedElement;else{if(closeHandler!=null)Frame.CloseRequested-=closeHandler;if(!ReferenceEquals(Frame,frame))Frame.DeactivateContent?.Invoke();}
        Frame=frame;overlay.Content=view;overlay.Width=Math.Min(530,Math.Max(0,ActualWidth));overlay.Visibility=Visibility.Visible;
        closeHandler=()=>{if(ReferenceEquals(Frame,frame))Hide(frame);};frame.CloseRequested+=closeHandler;Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(Frame,frame))frame.CancelButton.Focus();});return true;
    }
    public void Hide(WorkspaceDrawer frame){if(!ReferenceEquals(Frame,frame))return;if(closeHandler!=null)frame.CloseRequested-=closeHandler;closeHandler=null;overlay.Content=null;overlay.Visibility=Visibility.Collapsed;Frame=null;var restore=previousFocus;previousFocus=null;Dispatcher.BeginInvoke(()=>{if(Frame==null&&restore is UIElement element&&element.IsVisible&&element.IsEnabled)Keyboard.Focus(element);});}
    public bool Dismiss(){if(Frame==null)return true;return Frame.RequestClose();}
}
