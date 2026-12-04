#nullable enable annotations
using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading.Tasks;

namespace WhaleLauncher;

public sealed class SkillScope
{
    public bool Private { get; set; }
    public string[] PrivateAccountIds { get; set; } = Array.Empty<string>();
    public string GroupMode { get; set; } = "off";
    public string[] GroupAccountIds { get; set; } = Array.Empty<string>();
    public SkillGroupTarget[] GroupTargets { get; set; } = Array.Empty<SkillGroupTarget>();
    public bool Groups { get; set; }
    public string[] GroupIds { get; set; } = Array.Empty<string>();
    public Dictionary<string,SkillAccountGroupRule> AccountGroups { get; set; } = new(StringComparer.Ordinal);
}
public sealed class SkillGroupTarget
{
    public string AccountId { get; set; } = "";
    public string GroupId { get; set; } = "";
}
public sealed class SkillAccountGroupRule
{
    public bool Enabled { get; set; }
    public bool RestrictToSelected { get; set; } = true;
    public string[] GroupIds { get; set; } = Array.Empty<string>();
    public SkillAccountGroupRule Copy() => new(){Enabled=Enabled,RestrictToSelected=RestrictToSelected,GroupIds=(string[])GroupIds.Clone()};
}
public sealed class SkillTargetAccount
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Wxid { get; set; } = "";
    public bool Current { get; set; }
    public bool Connected { get; set; }
    public override string ToString() => (string.IsNullOrWhiteSpace(Name)?"账号名称待同步":Name)+" · "+(string.IsNullOrWhiteSpace(Wxid)?Id:Wxid)+(Current?"（当前账号）":"");
}
public sealed class SkillTargetGroup
{
    public string AccountId { get; set; } = "";
    public string AccountName { get; set; } = "";
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Remark { get; set; } = "";
    public string Label { get; set; } = "";
}
public sealed class SkillDirectoryStatus
{
    public string AccountId { get; set; } = "";
    public bool Available { get; set; }
    public string Message { get; set; } = "";
}
public sealed class SkillTargets
{
    public SkillTargetAccount[] Accounts { get; set; } = Array.Empty<SkillTargetAccount>();
    public string CurrentAccountId { get; set; } = "";
    public string SelectedAccountId { get; set; } = "";
    public bool Connected { get; set; }
    public bool CanConfigureGroups { get; set; }
    public bool GroupsAvailable { get; set; }
    public string CacheStatus { get; set; } = "missing";
    public JsonElement UpdatedAt { get; set; }
    public SkillTargetGroup[] Groups { get; set; } = Array.Empty<SkillTargetGroup>();
    public SkillTargetGroup[] AllGroups { get; set; } = Array.Empty<SkillTargetGroup>();
    public SkillDirectoryStatus[] DirectoryStatuses { get; set; } = Array.Empty<SkillDirectoryStatus>();
    public bool LegacyGroupModeConflict { get; set; }
    public string Message { get; set; } = "";
    public bool LegacyNeedsAccountBinding { get; set; }
    public bool LegacyPrivateNeedsAccountBinding { get; set; }
}
public sealed class SkillRun
{
    public string RunId { get; set; } = "";
    public string SkillId { get; set; } = "";
    public string Status { get; set; } = "";
    public string Text { get; set; } = "";
    public string StartedAt { get; set; } = "";
    public string FinishedAt { get; set; } = "";
    public string Origin { get; set; } = "";
    public string Trigger { get; set; } = "";
    public string? ErrorCode { get; set; }
    public string? ErrorMessage { get; set; }
    public JsonElement ToolCalls { get; set; }
    public JsonElement Error { get; set; }
}
public class SkillSummary
{
    public override string ToString()=>string.IsNullOrWhiteSpace(Name)?Id:Name;
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Description { get; set; } = "";
    public string Provider { get; set; } = "";
    public string? Version { get; set; }
    public bool Enabled { get; set; }
    public bool Configured { get; set; }
    public bool BuiltIn { get; set; }
    public long Revision { get; set; }
    public SkillScope Scope { get; set; } = new();
    public bool OwnerOnly { get; set; } = true;
    public bool CredentialConfigured { get; set; }
    public SkillRun? LastRun { get; set; }
}
public sealed class SkillDetail : SkillSummary
{
    public string Instructions { get; set; } = "";
    public string[] Requirements { get; set; } = Array.Empty<string>();
    public JsonElement Tools { get; set; }
}
public sealed class SkillInspection
{
    public string InspectionId { get; set; } = "";
    public SkillDetail Skill { get; set; } = new();
    public string[] Requirements { get; set; } = Array.Empty<string>();
    public string[] Warnings { get; set; } = Array.Empty<string>();
}
public sealed class SkillRunsPage
{
    public SkillRun[] Items { get; set; } = Array.Empty<SkillRun>();
    public string? NextCursor { get; set; }
}
public sealed class WechatReport
{
    public string TaskId { get; set; } = "";
    public string RunId { get; set; } = "";
    public string Status { get; set; } = "";
    public long UpdatedAt { get; set; }
    public string DeliveryStatus { get; set; } = "";
    public string DeliveryReason { get; set; } = "";
}
public sealed class SkillsException : Exception
{
    public int StatusCode { get; }
    public string Code { get; }
    public SkillsException(ApiResult result) : base(result.Error.Length > 0 ? result.Error : "技能服务暂不可用，请刷新后重试。")
    { StatusCode=result.StatusCode; Code=result.Str("code"); }
}

// Only talks to the owned loopback API. Credentials are write-only, never cached here.
public sealed class SkillsClient
{
    readonly RuntimeSupervisor supervisor;
    static readonly JsonSerializerOptions Options=new() { PropertyNameCaseInsensitive=true };
    public SkillsClient(RuntimeSupervisor supervisor) => this.supervisor=supervisor;
    async Task<ApiResult> Get(string path)
    {
        var r=await Api.Get(supervisor.Url,path,20); Check(r); return r;
    }
    async Task<ApiResult> Post(string path, object body, int timeout=30)
    {
        var r=await Api.PostJson(supervisor.Url,path,body,timeout); Check(r); return r;
    }
    static void Check(ApiResult result) { if(!result.Ok) throw new SkillsException(result); }
    static T Parse<T>(JsonElement json) where T:new() => json.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null ? new T() : JsonSerializer.Deserialize<T>(json.GetRawText(),Options) ?? new T();
    public async Task<SkillSummary[]> List(string query,string state)
    {
        var r=await Get("/api/skills?q="+Uri.EscapeDataString(query)+"&state="+state);
        return r.Prop("items").Deserialize<SkillSummary[]>(Options) ?? Array.Empty<SkillSummary>();
    }
    public async Task<SkillDetail> Detail(string id) => Parse<SkillDetail>((await Get("/api/skills/detail?id="+Uri.EscapeDataString(id))).Prop("skill"));
    public async Task<SkillTargets> Targets(string skillId,string accountId="")
        => Parse<SkillTargets>((await Get("/api/skills/targets?skillId="+Uri.EscapeDataString(skillId)+"&accountId="+Uri.EscapeDataString(accountId))).Root);
    public async Task<SkillInspection> Inspect(string type,string source,string baseUrl)
        => Parse<SkillInspection>((await Post("/api/skills/inspect",new { sourceType=type,source,baseUrl },60)).Root);
    public async Task<SkillDetail> Install(string inspectionId,string key)
    {
        var body=new Dictionary<string,object>{{"inspectionId",inspectionId}};
        if(!string.IsNullOrWhiteSpace(key)) body["apiKey"]=key.Trim();
        return Parse<SkillDetail>((await Post("/api/skills/install",body,120)).Prop("skill"));
    }
    public async Task<SkillDetail> Configure(string id,long revision,object patch)
        => Parse<SkillDetail>((await Post("/api/skills/config",new {id,revision,patch})).Prop("skill"));
    public async Task Remove(string id,long revision) => await Post("/api/skills/remove",new {id,revision});
    public async Task<SkillRun> Test(string id,string question)
        => Parse<SkillRun>((await Post("/api/skills/test",new {id,question},180)).Prop("run"));
    public async Task<SkillRunsPage> Runs(string? skillId=null,string? before=null)
        => Parse<SkillRunsPage>((await Get("/api/skills/runs?limit=30&skillId="+Uri.EscapeDataString(skillId??"")+"&before="+Uri.EscapeDataString(before??""))).Root);
    public async Task<WechatReport[]> Reports()
        => (await Get("/api/skills/reports")).Prop("items").Deserialize<WechatReport[]>(Options) ?? Array.Empty<WechatReport>();
}
