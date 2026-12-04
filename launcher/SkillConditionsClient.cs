#nullable enable annotations
using System;
using System.Text.Json;
using System.Threading.Tasks;

namespace WhaleLauncher;
public sealed class ConditionTask
{
    public string Id { get; set; }="";public string Name { get; set; }="";public long Revision { get; set; }public string Status { get; set; }="paused";public string Kind { get; set; }="condition";
    public string Instructions { get; set; }="";public string ParseSummary { get; set; }="";public bool InstructionsGenerated { get; set; }
    public string SkillId { get; set; }="";public string Question { get; set; }="";public string AccountId { get; set; }="";public ScheduleTarget Target { get; set; }=new();
    public ConditionCheck Check { get; set; }=new();public ConditionRule Condition { get; set; }=new();public ConditionLimits Limits { get; set; }=new();
    public string? NextCheckAt { get; set; }public bool BaselineReady { get; set; }public ConditionObservation? LastObservation { get; set; }public ConditionRun? LastRun { get; set; }
    public SkillSchedule CommonFields()=>new(){Id=Id,Name=Name,Revision=Revision,Status=Status,SkillId=SkillId,Question=Question,AccountId=AccountId,Target=Target};
}
public sealed class ConditionCheck{public int IntervalMinutes { get; set; }=30;public string Timezone { get; set; }="Asia/Shanghai";public ConditionWindow Window { get; set; }=new();}
public sealed class ConditionWindow{public bool Enabled { get; set; }public string Start { get; set; }="00:00";public string End { get; set; }="00:00";}
public sealed class ConditionRule{public string Mode { get; set; }="threshold";public string Metric { get; set; }="detail_count";public string Operator { get; set; }="gt";public long Value { get; set; }}
public sealed class ConditionLimits{public int CooldownMinutes { get; set; }=60;public int DailyCap { get; set; }=3;}
public sealed class ConditionObservation{public long? Value { get; set; }public bool Complete { get; set; }public string ObservedAt { get; set; }="";}
public sealed class ConditionRun
{
    public string Id { get; set; }="";public string Status { get; set; }="";public string? Evaluation { get; set; }public string? DeliveryStatus { get; set; }public string? QueryStatus { get; set; }
    public string? ErrorCode { get; set; }public string? Summary { get; set; }public string? Text { get; set; }public string? ScheduledAt { get; set; }public string? StartedAt { get; set; }
    public ConditionObservation? Observation { get; set; }public bool WouldTrigger { get; set; }
}
public sealed class ConditionRuns{public ConditionRun[] Items { get; set; }=Array.Empty<ConditionRun>();public string? NextCursor { get; set; }}
public sealed class ConditionParseReply
{
    public string Status { get; set; }="";public string? ParseId { get; set; }public string Summary { get; set; }="";
    public string[] Questions { get; set; }=Array.Empty<string>();public string[] Defaults { get; set; }=Array.Empty<string>();public string? ExpiresAt { get; set; }
}
public sealed class SkillConditionsClient
{
    readonly RuntimeSupervisor supervisor;const string Prefix="/api/skills/conditions";static readonly JsonSerializerOptions Options=new(){PropertyNameCaseInsensitive=true};
    public SkillConditionsClient(RuntimeSupervisor supervisor)=>this.supervisor=supervisor;
    async Task<ApiResult> Get(string path){var r=await Api.Get(supervisor.Url,Prefix+path,20);if(!r.Ok)throw new SkillsException(r);return r;}
    async Task<ApiResult> Post(string path,object body,int timeout=30){var r=await Api.PostJson(supervisor.Url,Prefix+path,body,timeout);if(!r.Ok)throw new SkillsException(r);return r;}
    static T Parse<T>(JsonElement obj) where T:new()=>obj.Deserialize<T>(Options)??new T();
    public async Task<ConditionParseReply> Recognize(string skillId,string instructions,string? taskId=null,long? revision=null)
    {
        var body=new System.Collections.Generic.Dictionary<string,object>{{"skillId",skillId},{"instructions",instructions}};if(taskId!=null){body["taskId"]=taskId;body["revision"]=revision!.Value;}
        return Parse<ConditionParseReply>((await Post("/parse",body,45)).Root);
    }
    public async Task<ConditionTask[]> List()=>(await Get("")).Prop("items").Deserialize<ConditionTask[]>(Options)??Array.Empty<ConditionTask>();
    public async Task<ConditionTask> Detail(string id)=>Parse<ConditionTask>((await Get("/detail?id="+Uri.EscapeDataString(id))).Prop("task"));
    public async Task<ScheduleTargets> Targets(string accountId)=>Parse<ScheduleTargets>((await Get("/targets?accountId="+Uri.EscapeDataString(accountId))).Root);
    public async Task<ConditionTask> Create(object fields)=>Parse<ConditionTask>((await Post("/create",fields)).Prop("task"));
    public async Task<ConditionTask> Update(string id,long revision,object patch)=>Parse<ConditionTask>((await Post("/update",new{id,revision,patch})).Prop("task"));
    public async Task<ConditionTask> State(string id,long revision,string status)=>Parse<ConditionTask>((await Post("/state",new{id,revision,status})).Prop("task"));
    public async Task<ConditionRun> Test(string id)=>Parse<ConditionRun>((await Post("/test",new{id},180)).Prop("run"));
    public async Task<ConditionRuns> Runs(string taskId,string? before=null)=>Parse<ConditionRuns>((await Get("/runs?taskId="+Uri.EscapeDataString(taskId)+"&limit=30&before="+Uri.EscapeDataString(before??""))).Root);
}
