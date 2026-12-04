#nullable enable annotations
using System;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace WhaleLauncher.Views;

internal static class SkillUi
{
    public static TextBlock Text(string text,string style="Small")
    {
        var view=new TextBlock{Text=text,TextWrapping=TextWrapping.Wrap};
        view.SetResourceReference(StyleProperty,style); return view;
    }
    static readonly DependencyProperty StyleProperty=FrameworkElement.StyleProperty;
    public static Button Button(string text,Action action,bool primary=false)
    {
        var b=new Button{Content=text,MinHeight=36,Margin=new Thickness(0,0,10,8),HorizontalAlignment=HorizontalAlignment.Left};
        b.SetResourceReference(StyleProperty,primary?"Primary":"Ghost");b.Click+=(_,_)=>action();return b;
    }
    public static Button AsyncButton(string text,Func<Task> action,bool primary=false) => Button(text,async ()=>await action(),primary);
    public static Border Card(UIElement child)
    {
        var b=new Border{Child=child,Padding=new Thickness(20),Margin=new Thickness(0,0,0,16)};
        b.SetResourceReference(StyleProperty,"Card");return b;
    }
    public static ScrollViewer Scroll(UIElement child) => new(){Content=child,VerticalScrollBarVisibility=ScrollBarVisibility.Hidden,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled,FocusVisualStyle=null};
    public static void Field(Panel parent,string caption,FrameworkElement field,string? help=null)
    {
        if(field.Parent is Panel oldParent)oldParent.Children.Remove(field);
        var box=new StackPanel{Margin=new Thickness(0,0,0,16)};
        var label=Text(caption);label.Margin=new Thickness(0,0,0,8);box.Children.Add(label);
        box.Children.Add(field);parent.Children.Add(box);
    }
    public static void Check(Panel parent,CheckBox check)
    { check.SetResourceReference(StyleProperty,"DarkCheck");check.Margin=new Thickness(0,0,0,12);parent.Children.Add(check); }
    public static void Gap(Panel parent,int height=12) => parent.Children.Add(new Border{Height=height});
    public static TextBox Multiline(string value="",int height=110) => new(){Text=value,AcceptsReturn=true,TextWrapping=TextWrapping.Wrap,Height=height,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,VerticalContentAlignment=VerticalAlignment.Top};
    public static string State(SkillSummary s) => s.BuiltIn?"内置":!s.Configured?"待配置":s.Enabled?"已启用":"已停用";
    public static string RunState(string state) => state switch {"success"=>"成功","needs_input"=>"需要补充信息","failed"=>"失败","cancelled"=>"已取消","running"=>"执行中",_=>state};
    public static string Time(string value) => DateTimeOffset.TryParse(value,out var date)?date.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss"):"暂无记录";
    public static string Error(Exception ex) => ex is SkillsException se && se.StatusCode==409 && (se.Code.Contains("revision")||se.Code.Contains("conflict")) ? "配置已在其他位置更新。请取消并重新打开配置，核对后再保存；本次修改没有覆盖最新配置。" : ex is SkillsException ? ex.Message : "操作失败，请检查本地技能服务后重试。";
    public static void Error(TextBlock target,Exception ex){SaveFeedback.Failed();target.Text=Error(ex);target.SetResourceReference(TextBlock.ForegroundProperty,"Bad");}
}
