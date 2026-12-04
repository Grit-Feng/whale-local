#nullable enable annotations
using System;
using System.Linq;
using System.Collections.Generic;
using System.Globalization;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;

namespace WhaleLauncher.Views;
public sealed class SkillScheduleEditor : UserControl
{
    readonly SkillSchedulesClient client;readonly SkillsClient skills;readonly SkillConditionsClient conditionsClient;
    readonly bool conditionMode;readonly ConditionTask? conditionExisting;
    readonly Button recognize;
    readonly TextBlock recognitionSummary=SkillUi.Text("尚未识别"),recognitionHeading=SkillUi.Text("执行摘要","H2");
    ConditionParseReply? recognition;string recognizedInstructions="",recognizedSkill="";bool parsing;int parseGeneration;
    readonly TextBox name=new(),question=SkillUi.Multiline("",100),time=new(){Text="09:00"};
    readonly ComboBox skill=new(){DisplayMemberPath="Name"},account=new(),chatType=new(){ItemsSource=new[]{"私聊","群聊"},SelectedIndex=0},frequency=new(){ItemsSource=new[]{"一次","每天","每周"},SelectedIndex=1};
    readonly DatePicker date=new(){SelectedDate=DateTime.UtcNow.AddHours(8).Date,Height=36};
    readonly CheckBox[] weekdays=Enumerable.Range(1,7).Select(x=>new CheckBox{Content=new[]{"周一","周二","周三","周四","周五","周六","周日"}[x-1],Tag=x,Margin=new Thickness(0,0,12,8)}).ToArray();
    readonly ScheduleTargetPicker target=new();readonly StackPanel dateSection=new(),weekSection=new();
    readonly TextBlock status,targetStatus=SkillUi.Text("");
    public WorkspaceDrawer Frame { get; }readonly Button save;
    readonly StackPanel body=new();SkillSchedule? existing;ScheduleTargets? directory;bool loading,busy,saving,active=true,initialized;int generation;
    public bool IsSaving=>saving;
    public event Action? CloseRequested;
    public string? SavedId { get; private set; }
    public SkillScheduleEditor(RuntimeSupervisor supervisor,SkillSchedule? task=null,bool conditionMode=false,ConditionTask? conditionTask=null)
    {
        this.conditionMode=conditionMode;conditionExisting=conditionTask;existing=conditionMode?conditionTask?.CommonFields():task;conditionsClient=new SkillConditionsClient(supervisor);client=new SkillSchedulesClient(supervisor);skills=new SkillsClient(supervisor);var title=task==null?"创建 Skill 定时任务":"编辑 Skill 定时任务";
        if(conditionMode)title=conditionTask==null?"创建条件推送任务":"编辑条件推送任务";
        Frame=new WorkspaceDrawer(title);Content=Frame;status=Frame.Status;Frame.Body.Content=body;
        save=SkillUi.AsyncButton("保存（暂停）",Save,true);recognize=SkillUi.AsyncButton("AI 识别",Recognize);if(conditionMode)Frame.SetActions(recognize,save);else Frame.SetActions(save);Frame.Busy=()=>saving;Frame.DeactivateContent=Deactivate;Frame.CloseRequested+=()=>CloseRequested?.Invoke();
        SkillUi.Field(body,"任务名称",name);SkillUi.Field(body,"使用技能",skill);SkillUi.Field(body,conditionMode?"任务要求":"查询问题与参数说明",question,conditionMode?"例如：每隔30分钟检查今天的企微封禁明细，超过10条时通知。可以同时说明通知间隔、每天次数和允许时段。":"可填写明确筛选条件或相对日期，例如“查询昨天的账号封禁情况”。每次执行按计划时间解释北京时间。");
        if(conditionMode)BuildConditionFields();else {
        SkillUi.Field(body,"执行频率",frequency);SkillUi.Field(dateSection,"日期（北京时间）",date);body.Children.Add(dateSection);SkillUi.Field(body,"时间（北京时间 HH:mm）",time);var weekRow=new WrapPanel();foreach(var day in weekdays){day.SetResourceReference(StyleProperty,"DarkCheck");weekRow.Children.Add(day);}SkillUi.Field(weekSection,"每周执行日",weekRow);body.Children.Add(weekSection);
        }
        SkillUi.Field(body,conditionMode?"用哪个微信发送通知":"发送微信账号",account);SkillUi.Field(body,conditionMode?"通知个人还是群聊":"接收会话类型",chatType);SkillUi.Field(body,conditionMode?"通知谁":"接收会话",target);targetStatus.Margin=new Thickness(0,0,0,12);body.Children.Add(targetStatus);body.Children.Add(SkillUi.AsyncButton("刷新会话目录",()=>LoadDirectory((account.SelectedItem as SkillTargetAccount)?.Id??"")));
        frequency.SelectionChanged+=(_,_)=>ShowTiming();account.SelectionChanged+=async(_,_)=>{if(!loading)await LoadDirectory((account.SelectedItem as SkillTargetAccount)?.Id??"");};chatType.SelectionChanged+=(_,_)=>{if(!loading)FilterTargets(false);};
        Loaded+=async(_,_)=>{if(!initialized){initialized=true;await Initialize();}};Unloaded+=(_,_)=>{target.Close();date.IsDropDownOpen=false;if(!saving)Deactivate();};ShowTiming();
    }
    void BuildConditionFields()
    {
        recognitionHeading.Margin=new Thickness(0,0,0,8);body.Children.Add(recognitionHeading);recognitionSummary.Margin=new Thickness(0,0,0,18);body.Children.Add(recognitionSummary);
        question.TextChanged+=(_,_)=>{if(!loading)InvalidateRecognition();};skill.SelectionChanged+=(_,_)=>{if(!loading)InvalidateRecognition();};save.IsEnabled=false;
    }
    void InvalidateRecognition()
    {
        if(!conditionMode)return;++parseGeneration;recognition=null;recognizedInstructions="";recognizedSkill="";parsing=false;recognize.IsEnabled=active&&!saving;
        save.IsEnabled=false;recognitionSummary.Text="任务要求或技能已变化，请重新点击“AI 识别”。";
    }
    bool MatchingRecognition()=>recognition?.Status=="ready"&&!string.IsNullOrEmpty(recognition.ParseId)&&recognizedInstructions==question.Text&&recognizedSkill==(skill.SelectedItem as SkillSummary)?.Id&&(!DateTimeOffset.TryParse(recognition.ExpiresAt,out var expires)||expires>DateTimeOffset.UtcNow);
    async Task Recognize()
    {
        if(!conditionMode||busy||parsing||!active)return;
        if(skill.SelectedItem is not SkillSummary selectedSkill||string.IsNullOrWhiteSpace(question.Text)){status.Text="请选择技能并填写任务要求，再点击AI识别。";return;}
        int request=++parseGeneration;string requirements=question.Text,skillId=selectedSkill.Id;recognition=null;parsing=true;recognize.IsEnabled=false;save.IsEnabled=false;recognitionSummary.Text="正在识别任务要求…";status.Text="";
        try
        {
            var parsed=await conditionsClient.Recognize(skillId,requirements,conditionExisting?.Id,conditionExisting?.Revision);
            if(request!=parseGeneration||!active||question.Text!=requirements||(skill.SelectedItem as SkillSummary)?.Id!=skillId)return;
            recognition=parsed;recognizedInstructions=requirements;recognizedSkill=skillId;
            recognitionSummary.Text=parsed.Summary;
            if(parsed.Questions.Length>0)recognitionSummary.Text+="\n需补充：\n"+string.Join("\n",parsed.Questions.Select(x=>"• "+x));
            if(parsed.Defaults.Length>0)recognitionSummary.Text+="\n"+string.Join("；",parsed.Defaults);
            if(parsed.Status!="ready")recognitionSummary.Text+="\n请在任务要求中补充或修改后，再次识别。";
            status.Text=parsed.Status=="ready"?"已识别，请核对执行摘要和接收对象后保存。":"尚不能保存此任务。";
        }
        catch(Exception ex){if(request==parseGeneration&&active){SkillUi.Error(status,ex);recognitionSummary.Text="识别未完成，请检查提示后重试。";}}
        finally{if(request==parseGeneration&&active){parsing=false;recognize.IsEnabled=true;save.IsEnabled=MatchingRecognition();}}
    }
    public bool TryClose()
    {
        return Frame.RequestClose();
    }
    public void Deactivate(){active=false;generation++;parseGeneration++;recognition=null;target.Close();date.IsDropDownOpen=false;}
    void ShowTiming(){dateSection.Visibility=frequency.SelectedIndex==0?Visibility.Visible:Visibility.Collapsed;weekSection.Visibility=frequency.SelectedIndex==2?Visibility.Visible:Visibility.Collapsed;}
    async Task Initialize()
    {
        busy=true;body.IsEnabled=false;save.IsEnabled=false;loading=true;status.Text="正在读取技能和账号…";
        try
        {
            var items=await skills.List("","all");if(!active)return;skill.ItemsSource=items;if(existing!=null)
            {name.Text=existing.Name;question.Text=existing.Question;skill.SelectedItem=items.FirstOrDefault(x=>x.Id==existing.SkillId);frequency.SelectedIndex=existing.Schedule.Type=="once"?0:existing.Schedule.Type=="weekly"?2:1;time.Text=existing.Schedule.Time;chatType.SelectedIndex=existing.Target.ChatType=="group"?1:0;
             if(DateTimeOffset.TryParse(existing.Schedule.At,out var at)){var beijing=at.ToOffset(TimeSpan.FromHours(8));date.SelectedDate=beijing.Date;time.Text=beijing.ToString("HH:mm");}foreach(var day in weekdays)day.IsChecked=existing.Schedule.Weekdays.Contains((int)day.Tag);}
            if(conditionExisting!=null){question.Text=string.IsNullOrWhiteSpace(conditionExisting.Instructions)?conditionExisting.Question:conditionExisting.Instructions;recognitionSummary.Text=string.IsNullOrWhiteSpace(conditionExisting.ParseSummary)?"请核对任务要求并点击AI识别，识别完成后才能保存。":conditionExisting.ParseSummary+"\n此为已保存摘要；修改后请重新识别。";if(conditionExisting.InstructionsGenerated)recognitionSummary.Text+="\n任务要求由旧配置转述，请核对后识别。";}
            await LoadDirectory(existing?.AccountId??"");if(!active)return;if(existing==null&&account.SelectedItem is SkillTargetAccount initial&&directory?.Items.Length==0)await LoadDirectory(initial.Id);status.Text="";
        }
        catch(Exception ex){if(active)SkillUi.Error(status,ex);}
        finally{if(active){loading=false;busy=false;body.IsEnabled=true;save.IsEnabled=!conditionMode||MatchingRecognition();ShowTiming();}}
    }
    async Task LoadDirectory(string accountId)
    {
        if(!active)return;
        if(directory?.SelectedAccountId!=accountId)target.SetItems(Array.Empty<ScheduleContact>(),null,"");
        int request=++generation;target.IsEnabled=false;targetStatus.Text="正在读取会话目录…";
        try{var value=conditionMode?await conditionsClient.Targets(accountId):await client.Targets(accountId);if(request!=generation||!active)return;directory=value;var was=loading;loading=true;account.ItemsSource=value.Accounts;account.SelectedItem=value.Accounts.FirstOrDefault(x=>x.Id==(accountId.Length>0?accountId:value.SelectedAccountId));loading=was;FilterTargets(true);targetStatus.Text=value.Message;}
        catch(Exception ex){if(request==generation&&active){directory=null;SkillUi.Error(targetStatus,ex);target.SetItems(Array.Empty<ScheduleContact>(),null,"目录读取失败，请重试。");}}
        finally{if(request==generation&&active)target.IsEnabled=true;}
    }
    void FilterTargets(bool preserve)
    {
        string type=chatType.SelectedIndex==1?"group":"private",id=(account.SelectedItem as SkillTargetAccount)?.Id??"";var items=directory?.Items.Where(x=>x.ChatType==type).ToArray()??Array.Empty<ScheduleContact>();
        ScheduleContact? old=preserve?target.Selected:null;if(old!=null&&!items.Any(x=>x.Id==old.Id&&x.ChatType==old.ChatType))old=null;
        if(old==null&&existing?.AccountId==id&&existing.Target.ChatType==type)old=items.FirstOrDefault(x=>x.Id==existing.Target.ChatId)??new ScheduleContact{Id=existing.Target.ChatId,ChatType=type,Name=existing.Target.Name,Label=existing.Target.Name+"（已保存，目录暂不可用）"};
        target.SetItems(items,old,directory?.Available==true?"":"仅展示已缓存或已保存的会话，不会自动连接微信。");
    }
    async Task Save()
    {
        if(busy||!active)return;var selectedSkill=skill.SelectedItem as SkillSummary;var selectedAccount=account.SelectedItem as SkillTargetAccount;var selectedTarget=target.Selected;
        if(name.Text.Trim().Length==0||question.Text.Trim().Length==0||selectedSkill==null||selectedAccount==null||selectedTarget==null){status.Text="请填写任务名称和问题，并选择技能、账号与接收会话。";return;}
        var timing=new Dictionary<string,object>();
        if(conditionMode)
        {
            if(!MatchingRecognition()){status.Text="请先点击AI识别，核对与当前任务要求一致的执行摘要后再保存。";save.IsEnabled=false;return;}
        }
        else
        {
        if(!TimeOnly.TryParseExact(time.Text.Trim(),"HH:mm",CultureInfo.InvariantCulture,DateTimeStyles.None,out var clock)){status.Text="时间请使用 HH:mm，例如 09:00。";return;}
        timing=new Dictionary<string,object>{{"type",frequency.SelectedIndex==0?"once":frequency.SelectedIndex==2?"weekly":"daily"},{"timezone","Asia/Shanghai"}};
        if(frequency.SelectedIndex==0){if(date.SelectedDate==null){status.Text="请选择执行日期。";return;}timing["at"]=new DateTimeOffset(date.SelectedDate.Value.Date.Add(clock.ToTimeSpan()),TimeSpan.FromHours(8)).ToString("O");}
        else{timing["time"]=clock.ToString("HH:mm");if(frequency.SelectedIndex==2){var days=weekdays.Where(x=>x.IsChecked==true).Select(x=>(int)x.Tag).ToArray();if(days.Length==0){status.Text="请选择至少一个执行日。";return;}timing["weekdays"]=days;}}
        }
        busy=true;saving=true;body.IsEnabled=false;save.IsEnabled=false;status.Text="正在保存…";
        try
        {
            var fields=new Dictionary<string,object>{{"name",name.Text.Trim()},{"skillId",selectedSkill.Id},{"question",question.Text.Trim()},{"accountId",selectedAccount.Id},{"target",new{chatType=selectedTarget.ChatType,chatId=selectedTarget.Id,name=selectedTarget.Name}}};
            if(conditionMode){fields.Remove("question");fields["instructions"]=question.Text;fields["parseId"]=recognition!.ParseId!;var saved=conditionExisting==null?await conditionsClient.Create(fields):await conditionsClient.Update(conditionExisting.Id,conditionExisting.Revision,fields);SavedId=saved.Id;}
            else{fields["schedule"]=timing;var saved=existing==null?await client.Create(fields):await client.Update(existing.Id,existing.Revision,fields);SavedId=saved.Id;}
            SaveFeedback.Saved();busy=false;saving=false;Deactivate();CloseRequested?.Invoke();
        }
        catch(Exception ex){if(active){if(conditionMode&&ex is SkillsException api&&api.Code.StartsWith("parse_",StringComparison.Ordinal))InvalidateRecognition();SkillUi.Error(status,ex);}}
        finally{busy=false;saving=false;body.IsEnabled=true;save.IsEnabled=!conditionMode||MatchingRecognition();recognize.IsEnabled=active;}
    }
}
