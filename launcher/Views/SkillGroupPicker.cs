#nullable enable annotations
using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Data;

namespace WhaleLauncher.Views;

/// <summary>Account-scoped directory picker. It never fetches contacts or saves configuration itself.</summary>
public sealed class SkillGroupPicker : UserControl
{
    sealed class Choice : ContactInfo
    {
        bool chosen;
        public bool Chosen { get=>chosen;set{if(Set(ref chosen,value))Changed?.Invoke();} }
        public bool CanSelect { get; set; }
        public string MissingTitle { get; set; } = "已保存群聊（名称暂不可用）";
        public string Title => string.IsNullOrWhiteSpace(Name)&&string.IsNullOrWhiteSpace(Remark)?MissingTitle:Display;
        public Action? Changed;
    }
    readonly Button opener=new(){MinHeight=36,HorizontalContentAlignment=HorizontalAlignment.Stretch};
    readonly Popup popup=new(){Placement=PlacementMode.Bottom,StaysOpen=false,AllowsTransparency=true,PopupAnimation=PopupAnimation.Fade};
    readonly TextBlock summary=SkillUi.Text("请选择群聊"),state=SkillUi.Text(""),count=SkillUi.Text("");
    readonly TextBox search=new(){ToolTip="搜索群名称或备注"};
    readonly CheckBox selectAll=new(){Content="全选",IsThreeState=true,Margin=new Thickness(0,0,0,10)};
    bool bulkChanging;bool? aggregateSelected;
    readonly ListBox list=new(){MinHeight=80,MaxHeight=230,BorderThickness=new Thickness(0),Background=System.Windows.Media.Brushes.Transparent};
    readonly Border popupBorder=new(){Padding=new Thickness(12),BorderThickness=new Thickness(1),CornerRadius=new CornerRadius(10)};
    readonly List<Choice> choices=new();
    bool replacing;
    string directoryMessage="";
    readonly string entity;
    public string ApplyHint { get; set; }="保存配置后生效";
    public event Action? SelectionChanged;
    public string[] SelectedIds => choices.Where(x=>x.Chosen).Select(x=>x.Wxid).Distinct(StringComparer.Ordinal).ToArray();
    public SkillGroupPicker(string entity="群聊")
    {
        this.entity=entity;summary.Text="请选择"+entity;search.ToolTip="搜索"+entity+"名称或备注";
        opener.SetResourceReference(StyleProperty,"Ghost");popup.PlacementTarget=opener;
        summary.TextTrimming=TextTrimming.CharacterEllipsis;summary.TextWrapping=TextWrapping.NoWrap;summary.SetResourceReference(TextBlock.ForegroundProperty,"Text");
        var caption=new DockPanel();var arrow=SkillUi.Text("⌄");DockPanel.SetDock(arrow,Dock.Right);arrow.Margin=new Thickness(10,0,0,0);caption.Children.Add(arrow);caption.Children.Add(summary);opener.Content=caption;
        var root=new Grid();root.Children.Add(opener);root.Children.Add(popup);Content=root;
        popupBorder.SetResourceReference(Border.BackgroundProperty,"CardBg");popupBorder.SetResourceReference(Border.BorderBrushProperty,"Line");popup.Child=popupBorder;
        var body=new StackPanel();popupBorder.Child=body;
        var searchLabel=SkillUi.Text("搜索"+entity+"名称或备注");searchLabel.Margin=new Thickness(0,0,0,8);body.Children.Add(searchLabel);body.Children.Add(search);search.Margin=new Thickness(0,0,0,10);selectAll.SetResourceReference(StyleProperty,"DarkCheck");body.Children.Add(selectAll);body.Children.Add(list);selectAll.Click+=(_,_)=>ToggleAll();
        state.Margin=new Thickness(0,10,0,0);body.Children.Add(state);count.Margin=new Thickness(0,8,0,0);body.Children.Add(count);
        var check=new FrameworkElementFactory(typeof(CheckBox));check.SetBinding(ToggleButton.IsCheckedProperty,new Binding(nameof(Choice.Chosen)){Mode=BindingMode.TwoWay,UpdateSourceTrigger=UpdateSourceTrigger.PropertyChanged});check.SetBinding(IsEnabledProperty,new Binding(nameof(Choice.CanSelect)));check.SetValue(MarginProperty,new Thickness(0,0,0,8));check.SetValue(HorizontalContentAlignmentProperty,HorizontalAlignment.Stretch);
        var lines=new FrameworkElementFactory(typeof(StackPanel));var name=new FrameworkElementFactory(typeof(TextBlock));name.SetBinding(TextBlock.TextProperty,new Binding(nameof(Choice.Title)));name.SetResourceReference(TextBlock.ForegroundProperty,"Text");name.SetValue(TextBlock.TextWrappingProperty,TextWrapping.Wrap);lines.AppendChild(name);
        var id=new FrameworkElementFactory(typeof(TextBlock));id.SetBinding(TextBlock.TextProperty,new Binding(nameof(Choice.Wxid)));id.SetResourceReference(TextBlock.ForegroundProperty,"Muted");id.SetValue(TextBlock.FontSizeProperty,11d);id.SetValue(MarginProperty,new Thickness(0,3,0,0));lines.AppendChild(id);check.AppendChild(lines);list.ItemTemplate=new DataTemplate{VisualTree=check};
        var itemStyle=new Style(typeof(ListBoxItem));itemStyle.Setters.Add(new Setter(Control.HorizontalContentAlignmentProperty,HorizontalAlignment.Stretch));itemStyle.Setters.Add(new Setter(Control.PaddingProperty,new Thickness(3)));list.ItemContainerStyle=itemStyle;
        ScrollViewer.SetHorizontalScrollBarVisibility(list,ScrollBarVisibility.Disabled);VirtualizingPanel.SetIsVirtualizing(list,true);VirtualizingPanel.SetVirtualizationMode(list,VirtualizationMode.Recycling);
        opener.Click+=(_,_)=>{popupBorder.Width=Math.Max(260,ActualWidth);popup.IsOpen=!popup.IsOpen;};
        popup.Opened+=(_,_)=>search.Focus();search.TextChanged+=(_,_)=>Filter();
        IsEnabledChanged+=(_,_)=>{if(!IsEnabled)Close();};Unloaded+=(_,_)=>Close();
    }
    public void SetDirectory(IEnumerable<ContactInfo> groups,IEnumerable<string> selectedIds,bool canSelectNew,string message)
    {
        replacing=true;Close();var saved=new HashSet<string>(selectedIds,StringComparer.Ordinal);choices.Clear();
        foreach(var info in groups.Where(x=>!string.IsNullOrWhiteSpace(x.Wxid)).GroupBy(x=>x.Wxid,StringComparer.Ordinal).Select(x=>x.First()))
            choices.Add(new Choice{Wxid=info.Wxid,Name=info.Name,Remark=info.Remark,IsGroup=true,Chosen=saved.Contains(info.Wxid),CanSelect=canSelectNew||saved.Contains(info.Wxid)});
        foreach(var id in saved.Where(id=>choices.All(x=>x.Wxid!=id)))choices.Add(new Choice{Wxid=id,IsGroup=true,Chosen=true,CanSelect=true});
        foreach(var item in choices){item.MissingTitle="已保存"+entity+"（名称暂不可用）";}
        foreach(var item in choices)item.Changed=()=>{if(bulkChanging)return;UpdateSummary();if(!replacing)SelectionChanged?.Invoke();};
        directoryMessage=message;search.Clear();replacing=false;Filter();UpdateSummary();
    }
    void Filter()
    {
        var visible=choices.Where(x=>ContactDirectory.Matches(x,search.Text)).ToArray();list.ItemsSource=visible;
        state.Text=visible.Length==0?(search.Text.Trim().Length>0?"没有匹配的"+entity+"。":directoryMessage.Length>0?directoryMessage:"暂无可选"+entity+"。"):directoryMessage;
        state.Visibility=state.Text.Length==0?Visibility.Collapsed:Visibility.Visible;UpdateSelectAll();
    }
    void UpdateSelectAll()
    {
        var visible=choices.Where(x=>x.CanSelect&&ContactDirectory.Matches(x,search.Text)).ToArray();var chosen=visible.Count(x=>x.Chosen);
        aggregateSelected=chosen==0?false:chosen==visible.Length?true:null;selectAll.Content=string.IsNullOrWhiteSpace(search.Text)?"全选":"全选搜索结果";selectAll.IsEnabled=visible.Length>0;selectAll.IsChecked=aggregateSelected;
    }
    void ToggleAll()
    {
        var visible=choices.Where(x=>x.CanSelect&&ContactDirectory.Matches(x,search.Text)).ToArray();if(visible.Length==0){UpdateSelectAll();return;}bool chosen=aggregateSelected!=true;bool changed=visible.Any(x=>x.Chosen!=chosen);
        bulkChanging=true;try{foreach(var item in visible)item.Chosen=chosen;}finally{bulkChanging=false;}UpdateSummary();if(changed&&!replacing)SelectionChanged?.Invoke();
    }
    void UpdateSummary()
    {
        UpdateSelectAll();var selected=choices.Where(x=>x.Chosen).ToArray();summary.Text=selected.Length==0?"请选择"+entity:string.Join("、",selected.Take(2).Select(x=>x.Title))+(selected.Length>2?$" 等 {selected.Length} 个{entity}":"");
        opener.ToolTip=selected.Length==0?"搜索并选择"+entity:string.Join("\n",selected.Select(x=>x.Title));count.Text=$"已选 {selected.Length} 个{entity}";
    }
    public void Close()=>popup.IsOpen=false;
}
