#nullable enable annotations
using System;
using System.Text.Json;
using System.Threading.Tasks;

namespace WhaleLauncher;
public sealed class SkillSchedule
{
    public string Id { get; set; }="";public string Name { get; set; }="";public long Revision { get; set; }
    public string Status { get; set; }="paused";public string SkillId { get; set; }="";public string Question { get; set; }="";
    public string AccountId { get; set; }="";public ScheduleTarget Target { get; set; }=new();public ScheduleTiming Schedule { get; set; }=new();
    public string? NextRunAt { get; set; }public ScheduleOccurrence? LastRun { get; set; }public string CreatedAt { get; set; }="";public string UpdatedAt { get; set; }="";
}
public sealed class ScheduleTarget
{
    public string ChatType { get; set; }="private";public string ChatId { get; set; }="";public string Name { get; set; }="";
}
public sealed class ScheduleTiming
{
    public string Type { get; set; }="daily";public string Timezone { get; set; }="Asia/Shanghai";public string At { get; set; }="";public string Time { get; set; }="09:00";public int[] Weekdays { get; set; }=Array.Empty<int>();
}
public sealed class ScheduleOccurrence
{
    public string Id { get; set; }="";public string TaskId { get; set; }="";public long TaskRevision { get; set; }
    public string ScheduledAt { get; set; }="";public string Status { get; set; }="";public string QueryStatus { get; set; }="";public string DeliveryStatus { get; set; }="";
    public string ErrorCode { get; set; }="";public string Summary { get; set; }="";public string Text { get; set; }="";public string StartedAt { get; set; }="";public string FinishedAt { get; set; }="";
}
public sealed class ScheduleContact
{
    public string Id { get; set; }="";public string Name { get; set; }="";public string Remark { get; set; }="";public string Label { get; set; }="";public string ChatType { get; set; }="private";
    public override string ToString()=>(Label.Length>0?Label:Name.Length>0?Name:Id)+" · "+Id;
}
public sealed class ScheduleTargets
{
    public SkillTargetAccount[] Accounts { get; set; }=Array.Empty<SkillTargetAccount>();public ScheduleContact[] Items { get; set; }=Array.Empty<ScheduleContact>();
    public string SelectedAccountId { get; set; }="";public bool Available { get; set; }public string Message { get; set; }="";
}
public sealed class ScheduleRuns
{
    public ScheduleOccurrence[] Items { get; set; }=Array.Empty<ScheduleOccurrence>();public string? NextCursor { get; set; }
}
public sealed class SkillSchedulesClient
{
    readonly RuntimeSupervisor supervisor;const string Prefix="/api/skills/schedules";
    static readonly JsonSerializerOptions Options=new(){PropertyNameCaseInsensitive=true};
    public SkillSchedulesClient(RuntimeSupervisor supervisor)=>this.supervisor=supervisor;
    async Task<ApiResult> Get(string suffix){var result=await Api.Get(supervisor.Url,Prefix+suffix,20);if(!result.Ok)throw new SkillsException(result);return result;}
    async Task<ApiResult> Post(string suffix,object body,int timeout=30){var result=await Api.PostJson(supervisor.Url,Prefix+suffix,body,timeout);if(!result.Ok)throw new SkillsException(result);return result;}
    static T Parse<T>(JsonElement obj) where T:new()=>obj.Deserialize<T>(Options)??new T();
    public async Task<SkillSchedule[]> List()=>(await Get("")).Prop("items").Deserialize<SkillSchedule[]>(Options)??Array.Empty<SkillSchedule>();
    public async Task<SkillSchedule> Detail(string id)=>Parse<SkillSchedule>((await Get("/detail?id="+Uri.EscapeDataString(id))).Prop("task"));
    public async Task<ScheduleTargets> Targets(string accountId="")=>Parse<ScheduleTargets>((await Get("/targets?accountId="+Uri.EscapeDataString(accountId))).Root);
    public async Task<SkillSchedule> Create(object fields)=>Parse<SkillSchedule>((await Post("/create",fields)).Prop("task"));
    public async Task<SkillSchedule> Update(string id,long revision,object patch)=>Parse<SkillSchedule>((await Post("/update",new{id,revision,patch})).Prop("task"));
    public async Task<SkillSchedule> State(string id,long revision,string status)=>Parse<SkillSchedule>((await Post("/state",new{id,revision,status})).Prop("task"));
    public async Task<ScheduleOccurrence> Test(string id)=>Parse<ScheduleOccurrence>((await Post("/test",new{id},180)).Prop("run"));
    public async Task<ScheduleRuns> Runs(string taskId,string? before=null)=>Parse<ScheduleRuns>((await Get("/runs?taskId="+Uri.EscapeDataString(taskId)+"&limit=30&before="+Uri.EscapeDataString(before??""))).Root);
}
