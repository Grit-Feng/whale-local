#nullable enable annotations
using System;
using System.Linq;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;

namespace WhaleLauncher.Views;
public sealed class ScheduleTargetPicker : UserControl
{
    readonly Button opener=new(){MinHeight=36,HorizontalContentAlignment=HorizontalAlignment.Left};
    readonly Popup popup=new(){Placement=PlacementMode.Bottom,StaysOpen=false,AllowsTransparency=true};
    readonly TextBox search=new();readonly ListBox list=new(){MaxHeight=220,MinHeight=80};readonly TextBlock hint=SkillUi.Text("");
    ScheduleContact[] items=Array.Empty<ScheduleContact>();bool loading;
    public ScheduleContact? Selected { get; private set; }
    public ScheduleTargetPicker()
    {
        opener.SetResourceReference(StyleProperty,"Ghost");opener.Content="选择接收会话";popup.PlacementTarget=opener;
        var root=new Grid();root.Children.Add(opener);root.Children.Add(popup);Content=root;
        var border=new Border{Padding=new Thickness(12),CornerRadius=new CornerRadius(10),BorderThickness=new Thickness(1)};border.SetResourceReference(Border.BackgroundProperty,"CardBg");border.SetResourceReference(Border.BorderBrushProperty,"Line");popup.Child=border;
        var body=new StackPanel();border.Child=body;body.Children.Add(SkillUi.Text("搜索会话名称或备注"));search.Margin=new Thickness(0,8,0,10);body.Children.Add(search);body.Children.Add(list);hint.Margin=new Thickness(0,8,0,0);body.Children.Add(hint);
        opener.Click+=(_,_)=>{border.Width=Math.Max(260,ActualWidth);popup.IsOpen=!popup.IsOpen;};search.TextChanged+=(_,_)=>Filter();
        list.SelectionChanged+=(_,_)=>{if(loading||list.SelectedItem is not ScheduleContact item)return;Selected=item;opener.Content=item.ToString();popup.IsOpen=false;};
        Unloaded+=(_,_)=>Close();IsEnabledChanged+=(_,_)=>{if(!IsEnabled)Close();};
    }
    public void SetItems(IEnumerable<ScheduleContact> values,ScheduleContact? selected,string message)
    {Close();items=values.ToArray();Selected=selected;opener.Content=selected?.ToString()??"选择接收会话";hint.Text=message;search.Clear();Filter();}
    void Filter(){loading=true;var q=search.Text.Trim();list.ItemsSource=items.Where(x=>q.Length==0||(x.Name+" "+x.Remark+" "+x.Label+" "+x.Id).Contains(q,StringComparison.OrdinalIgnoreCase)).ToArray();list.SelectedItem=items.FirstOrDefault(x=>x.Id==Selected?.Id&&x.ChatType==Selected?.ChatType);loading=false;}
    public void Close()=>popup.IsOpen=false;
}
