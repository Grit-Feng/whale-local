#nullable enable annotations
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
namespace WhaleLauncher.Views;
public sealed class RelationEditor : UserControl
{
 readonly ContactsPolicyClient client;readonly RelationRule? existing;
 readonly ComboBox account=new(),identity=new(){IsEditable=true,IsTextSearchEnabled=false},responseScope=new(){ItemsSource=new[]{"仅私聊","仅群聊","都回应"},SelectedIndex=-1};
 readonly TextBox communicationStyle=SkillUi.Multiline("",120);readonly ScheduleTargetPicker person=new();readonly StackPanel body=new();readonly Button save;ScheduleTargets? people;bool loading,alive=true,saving;int generation;string loadedAccount="";
 public WorkspaceDrawer Frame { get; }public string? SavedId { get; private set; }public event Action? Closed;
 static readonly string[] Scopes={"private","group","both"};
 public RelationEditor(RuntimeSupervisor sup,RelationRule? value=null)
 {
  client=new(sup);existing=value;Frame=new(value==null?"添加特别关注":"编辑特别关注");Content=Frame;Frame.Body.Content=body;Frame.Busy=()=>saving;Frame.DeactivateContent=Deactivate;Frame.CloseRequested+=()=>Closed?.Invoke();save=SkillUi.AsyncButton("保存",Save,true);save.IsEnabled=false;Frame.SetActions(save);
  SkillUi.Field(body,"微信账号",account);SkillUi.Field(body,"联系人",person);
  var identityField=Placeholder(identity,"选择或输入新身份",()=>identity.Text,false);SkillUi.Field(body,"身份（可输入新增）",identityField);
  SkillUi.Field(body,"回应方式",responseScope);var attitudeField=Placeholder(communicationStyle,"",()=>communicationStyle.Text,true);SkillUi.Field(body,"沟通态度",attitudeField);
  identity.AddHandler(System.Windows.Controls.Primitives.TextBoxBase.TextChangedEvent,new TextChangedEventHandler((_,_)=>UpdatePlaceholders()));identity.SelectionChanged+=(_,_)=>Dispatcher.BeginInvoke(UpdatePlaceholders);communicationStyle.TextChanged+=(_,_)=>UpdatePlaceholders();
  account.SelectionChanged+=async(_,_)=>{if(!loading)await Load((account.SelectedItem as SkillTargetAccount)?.Id??"");};responseScope.SelectionChanged+=(_,_)=>{save.IsEnabled=!loading&&!saving&&responseScope.SelectedIndex>=0;if(!loading&&responseScope.SelectedIndex>=0)Frame.Status.Text="";};
  if(existing!=null){identity.Text=IdentityName(existing);communicationStyle.Text=existing.CommunicationStyle;responseScope.SelectedIndex=existing.Legacy||existing.Version<2?-1:Array.IndexOf(Scopes,existing.ResponseScope);account.IsEnabled=false;person.IsEnabled=false;}
  Loaded+=async(_,_)=>await Load(existing?.AccountId??"");Unloaded+=(_,_)=>{if(!saving)Deactivate();};UpdatePlaceholders();
  Grid Placeholder(FrameworkElement field,string text,Func<string> current,bool multiline)
  {var grid=new Grid();grid.Children.Add(field);var hint=SkillUi.Text(text);hint.IsHitTestVisible=false;hint.Margin=new Thickness(12,multiline?10:0,28,0);hint.VerticalAlignment=multiline?VerticalAlignment.Top:VerticalAlignment.Center;grid.Children.Add(hint);hint.Tag=current;return grid;}
  void UpdatePlaceholders(){foreach(var group in body.Children.OfType<StackPanel>())foreach(var grid in group.Children.OfType<Grid>())foreach(var hint in grid.Children.OfType<TextBlock>())if(hint.Tag is Func<string> current)hint.Visibility=string.IsNullOrEmpty(current())?Visibility.Visible:Visibility.Collapsed;}
 }
 void Deactivate(){alive=false;generation++;person.Close();identity.IsDropDownOpen=false;}
 async Task Load(string id)
 {
  if(!alive)return;int request=++generation;loading=true;save.IsEnabled=false;account.IsEnabled=false;Frame.Status.Text="正在读取联系人…";
  try
  {
   var users=await client.Targets("/api/relations",id,"user");if(request!=generation||!alive)return;string selected=id.Length>0?id:users.SelectedAccountId;if(id.Length==0&&selected.Length>0)users=await client.Targets("/api/relations",selected,"user");
   var catalog=selected.Length>0?await client.RelationRoles(selected):Array.Empty<string>();if(request!=generation||!alive)return;
   people=users;account.ItemsSource=users.Accounts;account.SelectedItem=users.Accounts.FirstOrDefault(x=>x.Id==selected);
   var current=existing?.AccountId==selected?users.Items.FirstOrDefault(x=>x.Id==existing.PersonId)??new ScheduleContact{Id=existing.PersonId,Name=existing.PersonName,ChatType="private"}:null;person.SetItems(users.Items,current,users.Message);
   var typed=existing!=null?IdentityName(existing):loadedAccount==selected?identity.Text:"";identity.ItemsSource=catalog;identity.Text=typed;loadedAccount=selected;
   Frame.Status.Text=existing!=null&&(existing.Legacy||existing.Version<2)?"请选择新的回应方式后保存":users.Available?"":users.Message;
  }
  catch(Exception ex){if(request==generation&&alive)SkillUi.Error(Frame.Status,ex);}
  finally{if(request==generation){loading=false;account.IsEnabled=existing==null;save.IsEnabled=alive&&responseScope.SelectedIndex>=0;}}
 }
 async Task Save()
 {
  if(saving||loading||!alive)return;if(account.SelectedItem is not SkillTargetAccount selectedAccount||person.Selected==null||string.IsNullOrWhiteSpace(identity.Text)){Frame.Status.Text="请选择账号、联系人并填写身份。";return;}if(responseScope.SelectedIndex<0){Frame.Status.Text="请选择新的回应方式后保存";return;}
  saving=true;body.IsEnabled=false;save.IsEnabled=false;Frame.Status.Text="正在保存…";
  try{var data=new Dictionary<string,object>{{"accountId",selectedAccount.Id},{"personId",person.Selected.Id},{"identity",identity.Text.Trim()},{"responseScope",Scopes[responseScope.SelectedIndex]},{"communicationStyle",communicationStyle.Text}};if(existing!=null){data["id"]=existing.Id;data["revision"]=existing.Revision;}var result=await client.SaveRelation(data);SavedId=result.Id;SaveFeedback.Saved();saving=false;Deactivate();Closed?.Invoke();}
  catch(Exception ex){SkillUi.Error(Frame.Status,ex);}finally{saving=false;body.IsEnabled=true;save.IsEnabled=alive&&responseScope.SelectedIndex>=0;}
 }
 internal static string IdentityName(RelationRule rule)=>!string.IsNullOrWhiteSpace(rule.Identity)?rule.Identity:rule.Role switch{"leader"=>"领导","colleague"=>"同事","client"=>"客户","friend"=>"朋友",_=>rule.RoleLabel.Length>0?rule.RoleLabel:"其他"};
}
public sealed class RelationsPage : UserControl
{
 readonly RuntimeSupervisor sup;readonly ContactsPolicyClient client;readonly DrawerHost drawerHost=new();readonly StackPanel rows=new();readonly TextBox search=new(){Width=260};readonly TextBlock status=SkillUi.Text("");bool busy;int generation;RelationEditor? editor;
 public RelationsPage(RuntimeSupervisor sup)
 {
  this.sup=sup;client=new(sup);Content=drawerHost;var page=new DockPanel{Margin=new Thickness(24)};drawerHost.Workspace.Content=page;var header=new StackPanel();DockPanel.SetDock(header,Dock.Top);page.Children.Add(header);header.Children.Add(SkillUi.Text("特别关注","H1"));var tools=new WrapPanel{Margin=new Thickness(0,18,0,8)};search.Margin=new Thickness(0,0,10,8);search.ToolTip="搜索联系人或身份";tools.Children.Add(search);tools.Children.Add(SkillUi.AsyncButton("搜索 / 刷新",Refresh));tools.Children.Add(SkillUi.AsyncButton("＋ 添加联系人",()=>Edit(null),true));header.Children.Add(tools);status.Margin=new Thickness(0,0,0,12);header.Children.Add(status);page.Children.Add(SkillUi.Scroll(rows));Loaded+=async(_,_)=>await Refresh();Unloaded+=(_,_)=>{generation++;};
 }
 async Task Refresh(){if(busy)return;busy=true;try{var items=await client.Relations(search.Text);rows.Children.Clear();if(items.Length==0)rows.Children.Add(SkillUi.Card(SkillUi.Text("还没有匹配的特别关注联系人。")));foreach(var item in items){var body=new StackPanel();body.Children.Add(SkillUi.Text(item.PersonName.Length>0?item.PersonName:item.PersonId,"H2"));SkillUi.Gap(body);body.Children.Add(SkillUi.Text(item.AccountId+" · "+RelationEditor.IdentityName(item)+" · "+ScopeName(item)));if(!string.IsNullOrWhiteSpace(item.CommunicationStyle)){SkillUi.Gap(body,8);var excerpt=item.CommunicationStyle.Replace("\r"," ").Replace("\n"," ");body.Children.Add(SkillUi.Text(excerpt.Length>70?excerpt[..70]+"…":excerpt));}var buttons=new WrapPanel{Margin=new Thickness(0,14,0,0)};buttons.Children.Add(SkillUi.AsyncButton("编辑",()=>Edit(item)));buttons.Children.Add(SkillUi.AsyncButton("移除",()=>Remove(item)));body.Children.Add(buttons);rows.Children.Add(SkillUi.Card(body));}status.Text="";}catch(Exception ex){SkillUi.Error(status,ex);}finally{busy=false;}}
 async Task Edit(RelationRule? item){if(!drawerHost.CanClose)return;int request=++generation;try{var rule=item==null?null:await client.Relation(item.Id);if(request!=generation)return;var view=new RelationEditor(sup,rule);editor=view;view.Closed+=async()=>{if(editor!=view)return;drawerHost.Hide(view.Frame);editor=null;if(view.SavedId!=null)await Refresh();};drawerHost.Show(view,view.Frame);}catch(Exception ex){SkillUi.Error(status,ex);}}
 async Task Remove(RelationRule item){if(MessageBox.Show(Window.GetWindow(this),"移除后此联系人恢复全局回应规则。确认移除？","移除特别关注",MessageBoxButton.OKCancel)!=MessageBoxResult.OK)return;try{await client.RemoveRelation(item.Id,item.Revision);await Refresh();}catch(Exception ex){SkillUi.Error(status,ex);}}
 static string ScopeName(RelationRule rule)=>rule.Legacy||rule.Version<2?"旧规则，待选择回应方式":rule.ResponseScope switch{"private"=>"仅私聊","group"=>"仅群聊","both"=>"都回应",_=>"未选择"};
}
