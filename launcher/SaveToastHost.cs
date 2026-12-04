#nullable enable annotations
using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
namespace WhaleLauncher;
public sealed class SaveToastHost : Border
{
 readonly TextBlock label=new(){TextWrapping=TextWrapping.Wrap};readonly DispatcherTimer debounce=new(){Interval=TimeSpan.FromMilliseconds(450)},hide=new(){Interval=TimeSpan.FromSeconds(2.5)};string pending="";int presentations;
 public SaveToastHost(){Visibility=Visibility.Collapsed;IsHitTestVisible=false;HorizontalAlignment=HorizontalAlignment.Center;VerticalAlignment=VerticalAlignment.Top;Margin=new Thickness(20,18,20,0);Padding=new Thickness(18,11,18,11);CornerRadius=new CornerRadius(10);BorderThickness=new Thickness(1);MaxWidth=460;SetResourceReference(BackgroundProperty,"CardBg");SetResourceReference(BorderBrushProperty,"Line");label.SetResourceReference(TextBlock.ForegroundProperty,"Ok");Child=label;
  Loaded+=(_,_)=>{SaveFeedback.Succeeded+=OnSaved;SaveFeedback.Failure+=OnFailed;};Unloaded+=(_,_)=>{SaveFeedback.Succeeded-=OnSaved;SaveFeedback.Failure-=OnFailed;debounce.Stop();hide.Stop();};debounce.Tick+=(_,_)=>{debounce.Stop();label.Text=pending;presentations++;Visibility=Visibility.Visible;hide.Stop();hide.Start();};hide.Tick+=(_,_)=>{hide.Stop();Visibility=Visibility.Collapsed;};}
 void OnFailed()=>Dispatcher.BeginInvoke(()=>{pending="";debounce.Stop();hide.Stop();Visibility=Visibility.Collapsed;});
 void OnSaved(string text)=>Dispatcher.BeginInvoke(()=>{pending=text;debounce.Stop();debounce.Start();});
}
