#nullable enable annotations
using System;
using System.Text.Json;
using System.Threading.Tasks;
namespace WhaleLauncher;
public sealed class RelationGroup{public string GroupId { get; set; }="";public string GroupName { get; set; }="";public bool ProactiveQuestions { get; set; }public string AtReply { get; set; }="inherit";}
public sealed class RelationRule{public int Version { get; set; }public bool Legacy { get; set; }public string LegacySummary { get; set; }="";public string Identity { get; set; }="";public string ResponseScope { get; set; }="";public string CommunicationStyle { get; set; }="";public string Id { get; set; }="";public string AccountId { get; set; }="";public string PersonId { get; set; }="";public string PersonName { get; set; }="";public string Role { get; set; }="other";public string RoleLabel { get; set; }="";public string PrivateReply { get; set; }="inherit";public RelationGroup[] Groups { get; set; }=Array.Empty<RelationGroup>();public long Revision { get; set; }}
public sealed class MemoryTarget{public string ChatType { get; set; }="private";public string ChatId { get; set; }="";public string Name { get; set; }="";}
public sealed class MemoryScope{public string AccountId { get; set; }="";public long Revision { get; set; }public MemoryTarget[] Targets { get; set; }=Array.Empty<MemoryTarget>();public string? UpdatedAt { get; set; }}
public sealed class MemoryJob{public string Id { get; set; }="";public string Kind { get; set; }="";public string Mode { get; set; }="";public string Status { get; set; }="";public string? From { get; set; }public string? To { get; set; }public MemoryTarget[] Targets { get; set; }=Array.Empty<MemoryTarget>();public long ReadCount { get; set; }public long StoredCount { get; set; }public string? ErrorCode { get; set; }}
public sealed class MemorySyncStatus{public string AccountId { get; set; }="";public bool Configured { get; set; }public bool FirstRun { get; set; }public bool QuickAvailable { get; set; }public string QuickReason { get; set; }="";public string? GapFrom { get; set; }public string? LoginAt { get; set; }public string? SessionStartedAt { get; set; }public string? LastStopAt { get; set; }public string? LastCheckpointAt { get; set; }public MemoryJob[] Jobs { get; set; }=Array.Empty<MemoryJob>();public string Message { get; set; }="";}
public sealed class MemorySyncResult{public MemoryScope Config { get; set; }=new();public MemoryJob Job { get; set; }=new();public bool Reused { get; set; }}
public sealed class ContactsPolicyClient
{
 readonly RuntimeSupervisor sup;static readonly JsonSerializerOptions Options=new(){PropertyNameCaseInsensitive=true};public ContactsPolicyClient(RuntimeSupervisor sup)=>this.sup=sup;
 async Task<ApiResult> Request(string path,object? body=null){var r=body==null?await Api.Get(sup.Url,path,25):await Api.PostJson(sup.Url,path,body,30);if(!r.Ok)throw new SkillsException(r);return r;}
 static T Parse<T>(JsonElement e) where T:new()=>e.Deserialize<T>(Options)??new T();
 public async Task<RelationRule[]> Relations(string query="",string accountId="")=>(await Request("/api/relations?q="+Uri.EscapeDataString(query)+"&accountId="+Uri.EscapeDataString(accountId))).Prop("items").Deserialize<RelationRule[]>(Options)??Array.Empty<RelationRule>();
 public async Task<string[]> RelationRoles(string accountId)=>(await Request("/api/relations/roles?accountId="+Uri.EscapeDataString(accountId))).Prop("roles").Deserialize<string[]>(Options)??Array.Empty<string>();
 public async Task<RelationRule> Relation(string id)=>Parse<RelationRule>((await Request("/api/relations/detail?id="+Uri.EscapeDataString(id))).Prop("rule"));
 public async Task<ScheduleTargets> Targets(string prefix,string accountId="",string type="user")=>Parse<ScheduleTargets>((await Request(prefix+"/targets?accountId="+Uri.EscapeDataString(accountId)+"&type="+type)).Root);
 public async Task<RelationRule> SaveRelation(object body)=>Parse<RelationRule>((await Request("/api/relations/save",body)).Prop("rule"));
 public async Task RemoveRelation(string id,long revision)=>await Request("/api/relations/remove",new{id,revision});
 public async Task<MemoryScope> Scope(string accountId)=>Parse<MemoryScope>((await Request("/api/memory-sync/config?accountId="+Uri.EscapeDataString(accountId))).Prop("config"));
 public async Task<MemoryScope> SaveScope(object body)=>Parse<MemoryScope>((await Request("/api/memory-sync/config",body)).Prop("config"));
 public async Task<MemorySyncStatus> MemoryStatus(string accountId)=>Parse<MemorySyncStatus>((await Request("/api/memory-sync/status?accountId="+Uri.EscapeDataString(accountId))).Prop("status"));
 public async Task<MemorySyncResult> Sync(object body)=>Parse<MemorySyncResult>((await Request("/api/memory-sync/sync",body)).Root);
 public async Task<MemoryJob> History(object body)=>Parse<MemoryJob>((await Request("/api/memory-sync/history",body)).Prop("job"));
 public async Task<MemoryJob> CancelHistory(string accountId,string jobId)=>Parse<MemoryJob>((await Request("/api/memory-sync/cancel",new{accountId,jobId})).Prop("job"));
}
