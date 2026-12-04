#nullable enable annotations
using System;
using System.Windows;
using System.Windows.Controls;
namespace WhaleLauncher;
/// <summary>Only new user input lives in Password. Saved-state overlay never enters request data.</summary>
public sealed class SecretField : UserControl
{
 readonly PasswordBox input=new();readonly TextBlock marker=new(){IsHitTestVisible=false,Margin=new Thickness(12,0,12,0),VerticalAlignment=VerticalAlignment.Center};
 readonly TextBlock unsaved=new(){Text="未保存",IsHitTestVisible=false,HorizontalAlignment=HorizontalAlignment.Right,VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(0,0,12,0),FontSize=11};
 string context="";bool hasSaved,suppressChange;string? stateLabel;
 public string Password{get=>input.Password;set=>input.Password=value??"";}
 public bool HasSaved=>hasSaved;public string Context=>context;
 public event RoutedEventHandler? PasswordChanged;
 public SecretField(){Height=36;MinHeight=36;var grid=new Grid();Content=grid;grid.Children.Add(input);marker.SetResourceReference(TextBlock.ForegroundProperty,"Muted");grid.Children.Add(marker);unsaved.SetResourceReference(TextBlock.ForegroundProperty,"Warn");grid.Children.Add(unsaved);input.PasswordChanged+=(_,e)=>{Render();if(!suppressChange)PasswordChanged?.Invoke(this,e);};Unloaded+=(_,_)=>Clear();Render();}
 public void SetContext(string scope,bool saved,string? label=null){if(context!=scope){context=scope;Clear();}SetSaved(saved,label);}
 public void SetSaved(bool saved,string? label=null){hasSaved=saved;stateLabel=label;Render();}
 public void MarkSaved(bool? saved=null){stateLabel=null;if(saved.HasValue)hasSaved=saved.Value;else if(!string.IsNullOrWhiteSpace(input.Password))hasSaved=true;Clear();Render();}
 public void ConfirmSaved(string scope,string submitted,bool saved){if(context!=scope)return;stateLabel=null;hasSaved=saved;if(input.Password==submitted)Clear();Render();}
 public static bool IsPlaceholder(string value)=>System.Text.RegularExpressions.Regex.IsMatch((value??"").Trim(),@"^(?:[*•●]{4,}|[^\s*•●]{2}\*{4}|[^\s*•●]{5}\*{4}[^\s*•●]{4})$");
 public void Clear(){suppressChange=true;try{input.Clear();}finally{suppressChange=false;}Render();}
 void Render(){bool draft=input.Password.Length>0;marker.Text=stateLabel??(hasSaved?"••••••  已配置":"未配置");marker.Visibility=draft?Visibility.Collapsed:Visibility.Visible;unsaved.Visibility=draft?Visibility.Visible:Visibility.Collapsed;input.Padding=new Thickness(12,0,draft?72:12,0);ToolTip=draft?"新密钥尚未保存。":hasSaved?"已配置；输入新值可替换，留空保留。":"输入新的密钥。";}
}
