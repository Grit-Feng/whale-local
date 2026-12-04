#nullable enable annotations
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
namespace WhaleLauncher.Views;

public sealed class AnalysisPage : UserControl {
    readonly AnalysisClient client; readonly SkillsClient skills;
    readonly DrawerHost host=new(); readonly StackPanel cards=new(); readonly TextBlock status=SkillUi.Text("");
    readonly DispatcherTimer timer=new(){Interval=TimeSpan.FromSeconds(1)};
    WorkspaceDrawer? drawer; AnalysisProfile? profile; AnalysisRun? current;
    readonly TextBox quickQuestion=SkillUi.Multiline("",110);
    readonly TextBox question=SkillUi.Multiline("",110),result=SkillUi.Multiline("",220);
    readonly TextBlock runState=SkillUi.Text(""),detailState=SkillUi.Text("");
    Button? start,cancelRun; bool busy,polling; int generation,listGeneration;
    string requestKey="",requestQuestion="";
    public AnalysisPage(RuntimeSupervisor supervisor,Action back) {
        client=new(supervisor);skills=new(supervisor);Content=host;UseLayoutRounding=true;SetResourceReference(ForegroundProperty,"Text");
        var grid=new Grid{Margin=new Thickness(24)};host.Workspace.Content=grid;
        grid.RowDefinitions.Add(new(){Height=GridLength.Auto});grid.RowDefinitions.Add(new(){Height=GridLength.Auto});grid.RowDefinitions.Add(new(){Height=new GridLength(1,GridUnitType.Star)});
        var header=new StackPanel();header.Children.Add(SkillUi.Button("返回技能库",()=>{if(host.Dismiss())back();}));header.Children.Add(SkillUi.Text("Agent 任务","H1"));var entry=new StackPanel{Margin=new Thickness(0,16,0,0)};SkillUi.Field(entry,"任务要求",quickQuestion);var entryActions=new WrapPanel();entryActions.Children.Add(SkillUi.AsyncButton("开始任务",OpenDefault,true));entryActions.Children.Add(SkillUi.AsyncButton("任务记录",()=>History("agent-composer")));entryActions.Children.Add(SkillUi.AsyncButton("可选范围",()=>Configure("agent-composer")));entryActions.Children.Add(SkillUi.AsyncButton("刷新",Refresh));entry.Children.Add(entryActions);header.Children.Add(entry);grid.Children.Add(header);
        Grid.SetRow(status,1);grid.Children.Add(status);var scroll=SkillUi.Scroll(cards);Grid.SetRow(scroll,2);grid.Children.Add(scroll);result.IsReadOnly=true;
        Loaded+=async(_,_)=>await Refresh();Unloaded+=(_,_)=>{listGeneration++;Deactivate();};timer.Tick+=async(_,_)=>await Poll();
    }
    async Task Refresh(){int g=++listGeneration;status.Text="正在读取…";try{var data=await client.Profiles();if(g!=listGeneration)return;cards.Children.Clear();status.Text=data.Runtime.Available?"":"Agent 运行环境暂不可用"+(string.IsNullOrEmpty(data.Runtime.ErrorCode)?"":" · "+data.Runtime.ErrorCode);foreach(var p in data.Items.Where(x=>x.Id!="agent-composer")){var body=new StackPanel();body.Children.Add(SkillUi.Text(p.Name,"H2"));body.Children.Add(SkillUi.Text(p.Enabled?"已启用":"未启用"));var actions=new WrapPanel{Margin=new Thickness(0,16,0,0)};actions.Children.Add(SkillUi.AsyncButton("配置",()=>Configure(p.Id)));actions.Children.Add(SkillUi.AsyncButton("试运行",()=>OpenTest(p.Id)));actions.Children.Add(SkillUi.AsyncButton("运行记录",()=>History(p.Id)));body.Children.Add(actions);cards.Children.Add(SkillUi.Card(body));}if(data.Items.Length==0)cards.Children.Add(SkillUi.Text("暂无专项 Skill"));}catch(Exception e){if(g==listGeneration)SkillUi.Error(status,e);}}
    WorkspaceDrawer Frame(string title){Deactivate();var f=new WorkspaceDrawer(title){Busy=()=>busy,DeactivateContent=Deactivate};drawer=f;host.Show(f,f);return f;}
    void Deactivate(){generation++;timer.Stop();current=null;polling=false;}
    async Task Configure(string id){
        if(!host.CanClose)return;var f=Frame("可选范围");int g=generation;f.Status.Text="正在读取…";busy=true;
        try{
            var p=await client.Profile(id);var catalog=await client.Profiles();var sources=await skills.List("","all");if(g!=generation)return;
            var body=new StackPanel();var automaticSkills=new CheckBox{Content="按任务自动选择 Skill",IsChecked=p.Skills.Length==0};SkillUi.Check(body,automaticSkills);
            var skillPicker=new SkillGroupPicker("Skill");var candidates=catalog.SkillCatalog.Select(x=>new ContactInfo{Wxid=x.Id,Name=x.Name.Length>0?x.Name:x.Id}).Concat(sources.Select(x=>new ContactInfo{Wxid=x.Id,Name=x.Name}));
            skillPicker.SetDirectory(candidates,p.Skills.Select(x=>x.Id),true,"");SkillUi.Field(body,"允许使用的 Skill",skillPicker);
            var providers=p.Providers.Length>0?p.Providers:p.Dependencies;var automaticProviders=new CheckBox{Content="按任务自动选择数据能力",IsChecked=providers.Length==0};SkillUi.Check(body,automaticProviders);
            var providerPicker=new SkillGroupPicker("数据能力");providerPicker.SetDirectory(sources.Select(x=>new ContactInfo{Wxid=x.Id,Name=x.Name}),providers.Select(x=>x.SkillId),true,"");SkillUi.Field(body,"允许使用的数据能力",providerPicker);
            void Update(){skillPicker.IsEnabled=automaticSkills.IsChecked!=true;providerPicker.IsEnabled=automaticProviders.IsChecked!=true;if(!skillPicker.IsEnabled)skillPicker.Close();if(!providerPicker.IsEnabled)providerPicker.Close();}
            automaticSkills.Checked+=(_,_)=>Update();automaticSkills.Unchecked+=(_,_)=>Update();automaticProviders.Checked+=(_,_)=>Update();automaticProviders.Unchecked+=(_,_)=>Update();Update();
            var originalDeactivate=f.DeactivateContent;f.DeactivateContent=()=>{skillPicker.Close();providerPicker.Close();originalDeactivate?.Invoke();};f.Body.Content=body;
            var save=SkillUi.AsyncButton("保存范围",async()=>{
                if(busy)return;
                if(automaticSkills.IsChecked!=true&&skillPicker.SelectedIds.Length==0||automaticProviders.IsChecked!=true&&providerPicker.SelectedIds.Length==0){f.Status.Text="请选择允许使用的范围，或启用自动选择。";return;}
                busy=true;f.Status.Text="正在保存…";
                try{var patch=new AnalysisProfile{Id=p.Id,Revision=p.Revision,Enabled=p.Enabled,Skills=automaticSkills.IsChecked==true?Array.Empty<AnalysisSkillRef>():skillPicker.SelectedIds.Select(x=>new AnalysisSkillRef{Id=x}).ToArray(),Providers=automaticProviders.IsChecked==true?Array.Empty<AnalysisDependency>():providerPicker.SelectedIds.Select(x=>new AnalysisDependency{SkillId=x,Label=sources.FirstOrDefault(s=>s.Id==x)?.Name??x}).ToArray()};await client.Save(patch);if(g!=generation)return;SaveFeedback.Saved();host.Hide(f);f.DeactivateContent?.Invoke();await Refresh();}
                catch(Exception ex){if(g==generation)SkillUi.Error(f.Status,ex);}finally{busy=false;}
            },true);f.SetActions(save);f.Status.Text="";
        }catch(Exception e){if(g==generation)SkillUi.Error(f.Status,e);}finally{busy=false;}
    }
    async Task OpenDefault(){if(busy||!host.CanClose)return;var text=quickQuestion.Text.Trim();if(text.Length==0){status.Text="请填写任务要求。";return;}await OpenTest("agent-composer");if(profile?.Id!="agent-composer"||drawer==null||host.Frame!=drawer)return;question.Text=text;await Start();}
    async Task OpenTest(string id){if(!host.CanClose)return;var f=Frame("Agent 任务");int g=generation;busy=true;f.Status.Text="正在读取…";try{profile=null;var loadedProfile=await client.Profile(id);if(g!=generation)return;profile=loadedProfile;BuildTest(f);f.Status.Text="";}catch(Exception e){if(g==generation)SkillUi.Error(f.Status,e);}finally{busy=false;}}
    void BuildTest(WorkspaceDrawer f){var body=new StackPanel();Detach(question);Detach(result);Detach(runState);Detach(detailState);question.Text="";question.IsEnabled=true;question.Visibility=Visibility.Visible;result.Text="";runState.Text="";detailState.Text="";requestKey="";requestQuestion="";if(profile!=null)SkillUi.Field(body,"任务要求",question);body.Children.Add(runState);SkillUi.Field(body,"任务结果",result);body.Children.Add(detailState);f.Body.Content=body;start=SkillUi.AsyncButton("开始任务",Start,true);cancelRun=SkillUi.AsyncButton("取消运行",CancelRun);cancelRun.Visibility=Visibility.Collapsed;f.SetActions(start,cancelRun);}
    static void Detach(FrameworkElement element){if(element.Parent is Panel parent)parent.Children.Remove(element);else if(element.Parent is ContentControl content)content.Content=null;}
    async Task Start(){if(busy||current?.IsActive==true||profile==null||drawer==null)return;var text=question.Text.Trim();if(text.Length==0){drawer.Status.Text="请填写任务要求。";return;}int g=generation;var f=drawer;busy=true;start!.IsEnabled=false;f.Status.Text="正在提交…";if(requestQuestion!=text||requestKey.Length==0){requestQuestion=text;requestKey=Guid.NewGuid().ToString("N");}try{var r=await client.Start(profile.Id,text,requestKey);if(g!=generation)return;Apply(r);f.Status.Text="";}catch(Exception e){if(g==generation)SkillUi.Error(f.Status,e);}finally{busy=false;if(g==generation&&start!=null)start.IsEnabled=current?.IsActive!=true;}}
    async Task Poll(){if(polling||busy||current?.IsActive!=true)return;int g=generation;var id=current.RunId;polling=true;try{var r=await client.Run(id);if(g==generation&&current?.RunId==id){Apply(r);if(drawer!=null)drawer.Status.Text="";}}catch(Exception e){if(g==generation&&drawer!=null)SkillUi.Error(drawer.Status,e);}finally{if(g==generation)polling=false;}}
    async Task CancelRun(){if(busy||current?.IsActive!=true)return;int g=++generation;polling=false;busy=true;timer.Stop();if(cancelRun!=null)cancelRun.IsEnabled=false;try{var r=await client.Cancel(current.RunId);if(g==generation)Apply(r);}catch(Exception e){if(g==generation&&drawer!=null){SkillUi.Error(drawer.Status,e);if(current?.IsActive==true)timer.Start();}}finally{busy=false;if(g==generation&&cancelRun!=null)cancelRun.IsEnabled=true;}}
    void Apply(AnalysisRun r){current=r;runState.Text=State(r.Status)+" · "+Stage(r.Stage)+" · "+SkillUi.Time(r.UpdatedAt);result.Text=r.Summary;var notes=new List<string>();if(r.SelectedSkills.Length>0)notes.Add("已调用 Skill："+string.Join("、",r.SelectedSkills));if(r.ToolTrace.ValueKind==JsonValueKind.Array&&r.ToolTrace.GetArrayLength()>0){var last=r.ToolTrace.EnumerateArray().Last();notes.Add("最近步骤："+ToolName(String(last,"tool","")));}if(r.ErrorCode?.Length>0)notes.Add("运行错误："+r.ErrorCode);if(r.MissingDependencies.ValueKind==JsonValueKind.Array)foreach(var d in r.MissingDependencies.EnumerateArray())notes.Add("缺少能力："+String(d,"label",String(d,"slot","未配置")));if(r.AnalysisCoverage.ValueKind==JsonValueKind.Array)foreach(var d in r.AnalysisCoverage.EnumerateArray())notes.Add(String(d,"dimension","")+"："+CheckStatus(String(d,"status","unknown"))+(String(d,"note","").Length>0?" · "+String(d,"note",""):""));detailState.Text=string.Join("\n",notes);question.IsEnabled=!r.IsActive;if(start!=null)start.IsEnabled=!r.IsActive;if(cancelRun!=null)cancelRun.Visibility=r.IsActive?Visibility.Visible:Visibility.Collapsed;if(r.IsActive)timer.Start();else{timer.Stop();requestKey="";}}
    async Task History(string id){if(!host.CanClose)return;var f=Frame("任务记录");int g=generation;f.Status.Text="正在读取…";try{var runs=await client.Runs(id);if(g!=generation)return;var body=new StackPanel();if(runs.Length==0)body.Children.Add(SkillUi.Text("暂无运行记录"));foreach(var r in runs){var item=new StackPanel();item.Children.Add(SkillUi.Text(State(r.Status)+" · "+SkillUi.Time(r.CreatedAt)));item.Children.Add(SkillUi.AsyncButton("查看结果",()=>OpenRun(id,r.RunId)));body.Children.Add(SkillUi.Card(item));}f.Body.Content=body;f.Status.Text="";}catch(Exception e){if(g==generation)SkillUi.Error(f.Status,e);}}
    async Task OpenRun(string id,string runId){if(!host.CanClose)return;var f=Frame("任务结果");int g=generation;f.Status.Text="正在读取…";try{var r=await client.Run(runId);if(g!=generation)return;profile=null;BuildTest(f);question.Visibility=Visibility.Collapsed;start!.Visibility=Visibility.Collapsed;Apply(r);f.Status.Text="";}catch(Exception e){if(g==generation)SkillUi.Error(f.Status,e);}}
    static string String(JsonElement e,string key,string fallback)=>e.ValueKind==JsonValueKind.Object&&e.TryGetProperty(key,out var v)&&v.ValueKind==JsonValueKind.String?v.GetString()??fallback:fallback;
    static string ToolName(string name)=>name switch{"load_skill"=>"读取 Skill","list_data_tools"=>"读取可用能力","query_data"=>"查询数据","dataset_analyze"=>"分析本地数据","record_check"=>"记录检查结果","submit_report"=>"整理结论",_=>name};
    static string CheckStatus(string s)=>s switch{"checked"=>"已检查","missing"=>"缺少数据",_=>"无法判断"};
    static string State(string s)=>s switch{"queued"=>"等待执行","running"=>"运行中","needs_input"=>"需要补充信息","succeeded"=>"已完成","partial"=>"部分完成","failed"=>"失败","cancelled"=>"已取消","interrupted"=>"已中断",_=>s};
    static string Stage(string s)=>s switch{"preparing"=>"准备中","fetching"=>"获取数据","analyzing"=>"分析中","validating"=>"核对结果","finished"=>"结束",_=>s};
}
