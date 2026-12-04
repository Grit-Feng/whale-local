#nullable enable annotations
using System;
using System.Linq;
using System.Collections.Generic;
using System.Globalization;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
namespace WhaleLauncher.Views;
public sealed class MemorySyncPage : UserControl,IRefreshable
{
 sealed class Draft
 {
  public string[] Private=Array.Empty<string>(),Groups=Array.Empty<string>();public int Scene,Mode;public bool Earliest;
  public DateTime FromDate=DateTime.UtcNow.AddHours(8).Date.AddDays(-7),ToDate=DateTime.UtcNow.AddHours(8).Date;
  public string FromTime="00:00",ToTime=DateTime.UtcNow.AddHours(8).ToString("HH:mm");
 }
 readonly ContactsPolicyClient client;readonly ComboBox account=new(),scene=new(){ItemsSource=new[]{"私聊","群聊"},SelectedIndex=0},range=new(){ItemsSource=new[]{"指定时间段","全部历史"},SelectedIndex=0};
 readonly SkillGroupPicker targets=new("会话"){ApplyHint="点击同步后生效"};readonly TextBlock targetLabel=SkillUi.Text("联系人"),status=SkillUi.Text("");readonly StackPanel fields=new(),advancedFields=new(),dates=new();readonly Expander advanced=new(){Header="高级设置",IsExpanded=false,Margin=new Thickness(0,0,0,12)};
 readonly CheckBox earliest=new(){Content="最早",VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(10,0,0,0)};
 readonly DatePicker fromDate=new(),toDate=new();readonly TextBox fromTime=new(),toTime=new();readonly Button start,cancel;
 readonly Dictionary<string,Draft> drafts=new(StringComparer.Ordinal);MemoryScope? scope;ScheduleTargets? users,groups;MemorySyncStatus? latest;MemoryJob? activeJob;string activeAccount="";int shownScene,generation;bool loading,submitting,polling,rendering;
 public MemorySyncPage(RuntimeSupervisor sup,DrawerHost shared)
 {
  client=new(sup);var page=new Grid{Margin=new Thickness(24)};Content=page;page.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});page.RowDefinitions.Add(new RowDefinition{Height=new GridLength(1,GridUnitType.Star)});var title=SkillUi.Text("聊天记录同步","H1");title.Margin=new Thickness(0,0,0,22);page.Children.Add(title);
  SkillUi.Field(fields,"微信账号",account);advanced.SetResourceReference(ForegroundProperty,"Text");advanced.Content=advancedFields;advancedFields.Margin=new Thickness(0,14,0,0);fields.Children.Add(advanced);SkillUi.Field(advancedFields,"场景",scene);targetLabel.Margin=new Thickness(0,0,0,8);advancedFields.Children.Add(targetLabel);targets.Margin=new Thickness(0,0,0,16);advancedFields.Children.Add(targets);SkillUi.Field(advancedFields,"时间范围",range);
  void DateRow(string label,DatePicker picker,TextBox clock){var row=new Grid();row.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});row.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(110)});row.Children.Add(picker);clock.Margin=new Thickness(10,0,0,0);clock.ToolTip="HH:mm";Grid.SetColumn(clock,1);row.Children.Add(clock);if(ReferenceEquals(picker,fromDate)){row.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});earliest.SetResourceReference(StyleProperty,"DarkCheck");Grid.SetColumn(earliest,2);row.Children.Add(earliest);}SkillUi.Field(dates,label,row);}
  DateRow("开始时间（北京时间）",fromDate,fromTime);DateRow("结束时间（北京时间）",toDate,toTime);advancedFields.Children.Add(dates);var flow=new StackPanel();flow.Children.Add(fields);var scroll=SkillUi.Scroll(flow);Grid.SetRow(scroll,1);page.Children.Add(scroll);
  var footer=new StackPanel{Margin=new Thickness(0,12,0,0)};flow.Children.Add(footer);status.Margin=new Thickness(0,0,0,10);footer.Children.Add(status);var actions=new WrapPanel();start=SkillUi.AsyncButton("同步",Sync,true);cancel=SkillUi.AsyncButton("取消同步",Cancel);cancel.Visibility=Visibility.Collapsed;actions.Children.Add(start);actions.Children.Add(cancel);footer.Children.Add(actions);
  earliest.Checked+=(_,_)=>{fromDate.IsEnabled=false;fromTime.IsEnabled=false;};earliest.Unchecked+=(_,_)=>{fromDate.IsEnabled=true;fromTime.IsEnabled=true;};
  advanced.Expanded+=(_,_)=>
  advanced.Collapsed+=(_,_)=>{Capture();targets.Close();fromDate.IsDropDownOpen=false;toDate.IsDropDownOpen=false;};
  account.SelectionChanged+=async(_,_)=>{if(!loading&&!rendering){Capture();await Load((account.SelectedItem as SkillTargetAccount)?.Id??"");}};
  scene.SelectionChanged+=(_,_)=>{if(!loading&&!rendering){Capture();shownScene=Math.Max(0,scene.SelectedIndex);if(drafts.TryGetValue(activeAccount,out var d))d.Scene=shownScene;RenderTargets();}};
  range.SelectionChanged+=(_,_)=>{dates.Visibility=range.SelectedIndex==1?Visibility.Collapsed:Visibility.Visible;};
  Loaded+=async(_,_)=>await Load(activeAccount);Unloaded+=(_,_)=>{Capture();generation++;targets.Close();fromDate.IsDropDownOpen=false;toDate.IsDropDownOpen=false;};
 }
 void Capture()
 {
  if(rendering||loading||activeAccount.Length==0||!drafts.TryGetValue(activeAccount,out var d))return;
  if(shownScene==0)d.Private=targets.SelectedIds;else d.Groups=targets.SelectedIds;d.Scene=shownScene;d.Mode=Math.Max(0,range.SelectedIndex);d.FromDate=fromDate.SelectedDate??d.FromDate;d.ToDate=toDate.SelectedDate??d.ToDate;d.FromTime=fromTime.Text;d.ToTime=toTime.Text;d.Earliest=earliest.IsChecked==true;
 }
 async Task Load(string id)
 {
  if(submitting)return;int request=++generation;loading=true;activeJob=null;latest=null;if(id!=activeAccount){targets.SetDirectory(Array.Empty<ContactInfo>(),Array.Empty<string>(),false,"");scope=null;}fields.IsEnabled=false;UpdateButtons();status.Text="正在读取会话…";
  try
  {
   var people=await client.Targets("/api/memory-sync",id,"user");if(request!=generation)return;string selected=id.Length>0?id:people.SelectedAccountId;account.ItemsSource=people.Accounts;account.SelectedItem=people.Accounts.FirstOrDefault(x=>x.Id==selected);
   if(selected.Length==0){activeAccount="";scope=null;activeJob=null;latest=null;users=null;groups=null;status.Text="请选择微信账号。";return;}
   if(id.Length==0)people=await client.Targets("/api/memory-sync",selected,"user");var chats=await client.Targets("/api/memory-sync",selected,"group");var config=await client.Scope(selected);var current=await client.MemoryStatus(selected);if(request!=generation)return;
   activeAccount=selected;users=people;groups=chats;scope=config;latest=current;if(!drafts.TryGetValue(selected,out var draft)){draft=new Draft{Scene=config.Targets.Any(x=>x.ChatType=="group")&&!config.Targets.Any(x=>x.ChatType=="private")?1:0,Private=config.Targets.Where(x=>x.ChatType=="private").Select(x=>x.ChatId).ToArray(),Groups=config.Targets.Where(x=>x.ChatType=="group").Select(x=>x.ChatId).ToArray()};drafts[selected]=draft;}
   rendering=true;shownScene=draft.Scene;scene.SelectedIndex=draft.Scene;range.SelectedIndex=draft.Mode;fromDate.SelectedDate=draft.FromDate;toDate.SelectedDate=draft.ToDate;fromTime.Text=draft.FromTime;toTime.Text=draft.ToTime;earliest.IsChecked=draft.Earliest;rendering=false;RenderTargets();RenderStatus(current);
  }
  catch(Exception ex){if(request==generation){scope=null;SkillUi.Error(status,ex);}}
  finally{if(request==generation){loading=false;rendering=false;fields.IsEnabled=true;UpdateButtons();}}
 }
 void RenderTargets()
 {
  if(!drafts.TryGetValue(activeAccount,out var draft))return;var source=shownScene==0?users:groups;var selected=shownScene==0?draft.Private:draft.Groups;targetLabel.Text=shownScene==0?"联系人":"群聊";
  targets.SetDirectory(source?.Items.Select(x=>new ContactInfo{Wxid=x.Id,Name=x.Label.Length>0?x.Label:x.Name,Remark=x.Remark,IsGroup=shownScene==1})??Enumerable.Empty<ContactInfo>(),selected,source?.Available==true,source?.Available==true?"":"会话目录暂不可用，已有选择保留。");
 }
 void UpdateButtons()
 {
  bool ready=!loading&&!submitting&&scope!=null&&activeAccount.Length>0&&activeJob==null;start.IsEnabled=ready;cancel.IsEnabled=!submitting;cancel.Visibility=activeJob==null?Visibility.Collapsed:Visibility.Visible;
 }
 void RenderStatus(MemorySyncStatus current)
 {
  latest=current;activeJob=current.Jobs.LastOrDefault(x=>x.Status is "pending" or "running");var job=activeJob??current.Jobs.LastOrDefault();
  if(job==null)status.Text="";
  else status.Text=job.Status switch{"pending"=>"等待同步…","running"=>"正在同步 · 已读取 "+job.ReadCount+" 条，已保存 "+job.StoredCount+" 条","completed"=>"同步完成 · 已保存 "+job.StoredCount+" 条","cancelled"=>"同步已取消。","failed"=>"同步失败，请重新尝试。",_=>"同步状态："+job.Status};
  status.SetResourceReference(TextBlock.ForegroundProperty,job?.Status=="failed"?"Bad":"Muted");status.ToolTip=job?.ErrorCode;UpdateButtons();
 }
 public async Task RefreshAsync()
 {
  if(loading||submitting||polling||activeAccount.Length==0||activeJob==null)return;polling=true;string id=activeAccount;int request=generation;
  try{var value=await client.MemoryStatus(id);if(request==generation&&id==activeAccount)RenderStatus(value);}catch(Exception ex){if(request==generation)SkillUi.Error(status,ex);}finally{polling=false;}
 }
 async Task Sync()
 {
  if(loading||submitting||scope==null||activeJob!=null)return;Capture();bool automatic=!advanced.IsExpanded;
  string mode=automatic?"quick":range.SelectedIndex==1?"all":"range";
  var data=new Dictionary<string,object>{{"accountId",activeAccount},{"revision",scope.Revision},{"mode",mode}};
  if(automatic)data["selection"]="account";
  else{var ids=targets.SelectedIds;if(ids.Length==0){status.Text=shownScene==0?"请选择至少一位联系人。":"请选择至少一个群聊。";return;}data["chatType"]=shownScene==0?"private":"group";data["targets"]=ids.Select(id=>new{chatId=id}).ToArray();}
  if(mode=="range")
  {
   bool useEarliest=earliest.IsChecked==true;TimeOnly a=default;
   if(toDate.SelectedDate==null||!TimeOnly.TryParseExact(toTime.Text,"HH:mm",CultureInfo.InvariantCulture,DateTimeStyles.None,out var b)||(!useEarliest&&(fromDate.SelectedDate==null||!TimeOnly.TryParseExact(fromTime.Text,"HH:mm",CultureInfo.InvariantCulture,DateTimeStyles.None,out a)))){status.Text="请填写有效的日期和时间（HH:mm）。";return;}
   var from=useEarliest?DateTimeOffset.UnixEpoch:new DateTimeOffset(DateTime.SpecifyKind(fromDate.SelectedDate!.Value.Date.Add(a.ToTimeSpan()),DateTimeKind.Unspecified),TimeSpan.FromHours(8));var to=new DateTimeOffset(DateTime.SpecifyKind(toDate.SelectedDate.Value.Date.Add(b.ToTimeSpan()),DateTimeKind.Unspecified),TimeSpan.FromHours(8));if(from>=to||to>DateTimeOffset.UtcNow){status.Text="结束时间应晚于开始时间，且不能晚于现在。";return;}data["from"]=from.ToString("O");data["to"]=to.ToString("O");
  }
  submitting=true;fields.IsEnabled=false;UpdateButtons();status.SetResourceReference(TextBlock.ForegroundProperty,"Muted");status.Text="正在提交同步…";
  try{var result=await client.Sync(data);scope=result.Config;activeJob=result.Job is {Status:"pending" or "running"}?result.Job:null;status.Text=result.Job.Status=="completed"?"同步完成 · 已保存 "+result.Job.StoredCount+" 条":result.Reused?"正在继续同步…":"已提交同步任务。";}
  catch(Exception ex){SkillUi.Error(status,ex);}
  finally{submitting=false;fields.IsEnabled=true;UpdateButtons();}
 }
 async Task Cancel()
 {
  if(activeJob==null||submitting)return;submitting=true;UpdateButtons();try{await client.CancelHistory(activeAccount,activeJob.Id);RenderStatus(await client.MemoryStatus(activeAccount));}catch(Exception ex){SkillUi.Error(status,ex);}finally{submitting=false;UpdateButtons();}
 }
}
public sealed class SettingsWorkspacePage : UserControl,IRefreshable
{
 readonly RuntimeSupervisor sup;readonly DrawerHost drawerHost=new();readonly ContentControl host=new();readonly SettingsPage settings;MemorySyncPage? memory;readonly Button settingsButton,memoryButton;
 public SettingsWorkspacePage(RuntimeSupervisor sup)
 {
  this.sup=sup;settings=new(sup);Content=drawerHost;var page=new DockPanel();drawerHost.Workspace.Content=page;var tabs=new WrapPanel{Margin=new Thickness(24,18,24,0)};DockPanel.SetDock(tabs,Dock.Top);page.Children.Add(tabs);settingsButton=SkillUi.Button("设置",()=>Select(false),true);memoryButton=SkillUi.Button("聊天记录同步",()=>Select(true));tabs.Children.Add(settingsButton);tabs.Children.Add(memoryButton);page.Children.Add(host);Select(false);
 }
 void Select(bool selected){if(!drawerHost.CanClose)return;drawerHost.Dismiss();host.Content=selected?(memory??=new MemorySyncPage(sup,drawerHost)):settings;settingsButton.SetResourceReference(StyleProperty,selected?"Ghost":"Primary");memoryButton.SetResourceReference(StyleProperty,selected?"Primary":"Ghost");}
 public Task RefreshAsync()=>host.Content is IRefreshable page?page.RefreshAsync():Task.CompletedTask;
}
