#nullable enable annotations
using System;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;

namespace WhaleLauncher.Views;
public sealed class SkillSchedulesPage : UserControl
{
    readonly RuntimeSupervisor supervisor;readonly SkillSchedulesClient client;
    readonly StackPanel list=new(),records=new();readonly TextBlock status=SkillUi.Text(""),recordStatus;
    readonly DrawerHost drawerHost;
    SkillScheduleEditor? editor;int editorGeneration;
    public bool CanLeave=>drawerHost.CanClose;
    readonly WorkspaceDrawer recordPanel;readonly Button more;string? recordsTask,cursor;bool busy,recordsBusy,editing;int generation;
    public SkillSchedulesPage(RuntimeSupervisor supervisor,DrawerHost? sharedHost=null)
    {
        this.supervisor=supervisor;client=new SkillSchedulesClient(supervisor);UseLayoutRounding=true;SetResourceReference(ForegroundProperty,"Text");
        var root=new Grid{Margin=new Thickness(24)};drawerHost=sharedHost??new DrawerHost();if(sharedHost==null){Content=drawerHost;drawerHost.Workspace.Content=root;}else Content=root;root.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});root.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});root.RowDefinitions.Add(new RowDefinition{Height=new GridLength(1,GridUnitType.Star)});
        var header=new DockPanel();var add=SkillUi.AsyncButton("＋ 创建任务",()=>Edit(null),true);DockPanel.SetDock(add,Dock.Right);header.Children.Add(add);var heading=new StackPanel();heading.Children.Add(SkillUi.Text("Skill 定时任务","H1"));header.Children.Add(heading);root.Children.Add(header);
        var info=new StackPanel();info.Children.Add(SkillUi.AsyncButton("刷新",Refresh));status.Margin=new Thickness(0,0,0,12);info.Children.Add(status);Grid.SetRow(info,1);root.Children.Add(info);
        var scroll=SkillUi.Scroll(list);Grid.SetRow(scroll,2);root.Children.Add(scroll);
        recordPanel=new WorkspaceDrawer("执行记录");recordStatus=recordPanel.Status;recordPanel.Body.Content=records;more=SkillUi.AsyncButton("加载更多",()=>LoadRecords(false));recordPanel.SetActions(more);recordPanel.DeactivateContent=()=>{generation++;recordsBusy=false;};
        Unloaded+=(_,_)=>{editorGeneration++;editing=false;if(drawerHost.CanClose)drawerHost.Dismiss();};
        Loaded+=async(_,_)=>await Refresh();
    }
    public async Task Refresh()
    {
        if(busy)return;busy=true;status.Text="正在读取任务…";
        try{var items=await client.List();list.Children.Clear();if(items.Length==0){var empty=new StackPanel{Margin=new Thickness(0,25,0,25)};empty.Children.Add(SkillUi.Text("还没有 Skill 定时任务","H2"));list.Children.Add(SkillUi.Card(empty));}foreach(var item in items)list.Children.Add(Card(item));status.Text="";}
        catch(Exception ex){SkillUi.Error(status,ex);}
        finally{busy=false;}
    }
    Border Card(SkillSchedule item)
    {
        var body=new StackPanel();body.Children.Add(SkillUi.Text(item.Name,"H2"));SkillUi.Gap(body,8);
        body.Children.Add(SkillUi.Text(StateName(item.Status)+" · "+item.SkillId+" · "+Timing(item.Schedule)));SkillUi.Gap(body,10);
        body.Children.Add(SkillUi.Text(item.Question));SkillUi.Gap(body,10);body.Children.Add(SkillUi.Text("发送账号："+item.AccountId+"  →  "+(item.Target.ChatType=="group"?"群聊":"私聊")+" · "+(item.Target.Name.Length>0?item.Target.Name:item.Target.ChatId)));
        SkillUi.Gap(body,8);body.Children.Add(SkillUi.Text("下一次："+Beijing(item.NextRunAt)));if(item.LastRun!=null){SkillUi.Gap(body,8);body.Children.Add(SkillUi.Text("最近结果："+RunStatus(item.LastRun)));}
        var actions=new WrapPanel{Margin=new Thickness(0,16,0,0)};if(item.Status!="cancelled"){actions.Children.Add(SkillUi.AsyncButton("编辑",()=>Edit(item)));actions.Children.Add(SkillUi.AsyncButton(item.Status=="active"?"暂停":"启用",()=>SetState(item,item.Status=="active"?"paused":"active")));actions.Children.Add(SkillUi.AsyncButton("取消任务",()=>SetState(item,"cancelled")));actions.Children.Add(SkillUi.AsyncButton("试运行（不发送微信）",()=>Test(item)));}actions.Children.Add(SkillUi.AsyncButton("执行记录",()=>OpenRecords(item)));body.Children.Add(actions);return SkillUi.Card(body);
    }
    async Task Edit(SkillSchedule? item)
    {
        if(editing||!drawerHost.CanClose)return;if(!CloseEditor())return;editing=true;int request=++editorGeneration;
        try
        {
            var fresh=item==null?null:await client.Detail(item.Id);if(request!=editorGeneration)return;
            var view=new SkillScheduleEditor(supervisor,fresh);editor=view;
            view.CloseRequested+=async()=>{if(!ReferenceEquals(editor,view))return;var saved=view.SavedId;drawerHost.Hide(view.Frame);editor=null;if(saved!=null)await Refresh();};
            drawerHost.Show(view,view.Frame);
        }
        catch(Exception ex){if(request==editorGeneration)SkillUi.Error(status,ex);}finally{if(request==editorGeneration)editing=false;}
    }
    bool CloseEditor()
    {
        if(!drawerHost.CanClose)return false;editorGeneration++;editor?.Deactivate();if(editor!=null)drawerHost.Hide(editor.Frame);editor=null;return true;
    }
    async Task SetState(SkillSchedule item,string state)
    {
        if(busy)return;
        if(state=="cancelled"&&MessageBox.Show(Window.GetWindow(this),"取消后该任务不会再执行，历史记录保留。确认取消？","取消任务",MessageBoxButton.OKCancel,MessageBoxImage.Question)!=MessageBoxResult.OK)return;
        busy=true;list.IsEnabled=false;status.Text="正在更新任务状态…";
        try{await client.State(item.Id,item.Revision,state);status.Text="任务状态已更新。";SaveFeedback.Saved(state=="cancelled"?"任务已取消":"保存成功");}
        catch(Exception ex){SkillUi.Error(status,ex);return;}
        finally{busy=false;list.IsEnabled=true;}
        await Refresh();
    }
    async Task Test(SkillSchedule item)
    {
        if(busy)return;busy=true;list.IsEnabled=false;status.Text="正在试运行技能；本次不发送微信…";
        try{var run=await client.Test(item.Id);status.Text="试运行："+RunStatus(run)+"\n"+(!string.IsNullOrEmpty(run.Text)?run.Text:run.Summary??"")+"\n未发送微信。";}
        catch(Exception ex){SkillUi.Error(status,ex);}finally{busy=false;list.IsEnabled=true;}
    }
    async Task OpenRecords(SkillSchedule item){if(!drawerHost.CanClose)return;recordsTask=item.Id;cursor=null;generation++;records.Children.Clear();drawerHost.Show(recordPanel,recordPanel);await LoadRecords(true);}
    async Task LoadRecords(bool reset)
    {
        if((recordsBusy&&!reset)||recordsTask==null)return;recordsBusy=true;more.IsEnabled=false;var request=generation;recordStatus.Text="正在读取执行记录…";
        try{var page=await client.Runs(recordsTask,reset?null:cursor);if(request!=generation)return;if(reset)records.Children.Clear();foreach(var item in page.Items){var body=new StackPanel();body.Children.Add(SkillUi.Text(RunStatus(item),"H2"));SkillUi.Gap(body);body.Children.Add(SkillUi.Text("计划时间："+Beijing(item.ScheduledAt)));SkillUi.Gap(body,8);body.Children.Add(SkillUi.Text(item.Summary??""));if(!string.IsNullOrEmpty(item.ErrorCode))body.Children.Add(SkillUi.Text("原因："+item.ErrorCode));records.Children.Add(SkillUi.Card(body));}if(reset&&page.Items.Length==0)records.Children.Add(SkillUi.Text("还没有执行记录。"));cursor=page.NextCursor;more.Visibility=string.IsNullOrEmpty(cursor)?Visibility.Collapsed:Visibility.Visible;recordStatus.Text="";}
        catch(Exception ex){if(request==generation)SkillUi.Error(recordStatus,ex);}finally{if(request==generation){recordsBusy=false;more.IsEnabled=true;}}
    }
    static string StateName(string state)=>state switch{"active"=>"已启用","paused"=>"已暂停","cancelled"=>"已取消",_=>state};
    static string Beijing(string? value)=>DateTimeOffset.TryParse(value,out var parsed)?parsed.ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd HH:mm")+" 北京时间":"暂无安排";
    static string Timing(ScheduleTiming timing)=>timing.Type=="once"?"一次 · "+Beijing(timing.At):timing.Type=="weekly"?"每周 "+string.Join("、",timing.Weekdays.Select(x=>new[]{"","一","二","三","四","五","六","日"}[Math.Clamp(x,0,7)]))+" "+timing.Time+" 北京时间":"每天 "+timing.Time+" 北京时间";
    static string RunStatus(ScheduleOccurrence run)
    {
        if(run.QueryStatus=="needs_input")return "查询条件不足，请编辑任务后重试";
        var state=!string.IsNullOrEmpty(run.DeliveryStatus)?run.DeliveryStatus:run.Status;
        return state switch{"running"=>"查询中","ready"=>"查询完成，待发送","dispatch_intent"=>"已提交发送，尚未确认","sent_unconfirmed"=>"已尝试发送，尚未确认","confirmed"=>"已确认送达","failed"=>"执行失败","skipped"=>"已跳过","cancelled"=>"已取消","unknown"=>"发送结果未知，不自动重发","needs_input"=>"需要补充查询条件","success"=>"查询成功（未确认送达）",_=>state};
    }
}
