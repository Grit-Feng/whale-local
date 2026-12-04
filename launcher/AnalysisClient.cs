#nullable enable annotations
using System;
using System.Text.Json;
using System.Threading.Tasks;
namespace WhaleLauncher;

public sealed class AnalysisDependency { public string Slot {get;set;}=""; public string Label {get;set;}=""; public string SkillId {get;set;}=""; }
public sealed class AnalysisSkillRef { public string Id {get;set;}=""; public string Name {get;set;}=""; }
public sealed class AnalysisProfile {
    public string Id {get;set;}=""; public string Name {get;set;}=""; public long Revision {get;set;}
    public bool Enabled {get;set;} public string Instructions {get;set;}="";
    public string[] RequiredDimensions {get;set;}=Array.Empty<string>();
    public AnalysisDependency[] Dependencies {get;set;}=Array.Empty<AnalysisDependency>();
    public AnalysisDependency[] Providers {get;set;}=Array.Empty<AnalysisDependency>();
    public AnalysisSkillRef[] Skills {get;set;}=Array.Empty<AnalysisSkillRef>();
}
public sealed class AnalysisRuntime { public bool Available {get;set;} public string Version {get;set;}=""; public string? ErrorCode {get;set;} }
public sealed class AnalysisProfiles { public AnalysisProfile[] Items {get;set;}=Array.Empty<AnalysisProfile>(); public AnalysisSkillRef[] SkillCatalog {get;set;}=Array.Empty<AnalysisSkillRef>(); public AnalysisRuntime Runtime {get;set;}=new(); }
public sealed class AnalysisRun {
    public string RunId {get;set;}=""; public string ProfileId {get;set;}=""; public string Status {get;set;}=""; public string Stage {get;set;}="";
    public string CreatedAt {get;set;}=""; public string UpdatedAt {get;set;}=""; public string Summary {get;set;}=""; public string? ErrorCode {get;set;}
    public JsonElement MissingDependencies {get;set;} public JsonElement AnalysisCoverage {get;set;}
    public string[] SelectedSkills {get;set;}=Array.Empty<string>(); public JsonElement ToolTrace {get;set;}
    public bool IsActive=>Status is "queued" or "running";
}
public sealed class AnalysisClient {
    readonly RuntimeSupervisor supervisor;
    static readonly JsonSerializerOptions Options=new(){PropertyNameCaseInsensitive=true};
    public AnalysisClient(RuntimeSupervisor supervisor)=>this.supervisor=supervisor;
    static T Parse<T>(JsonElement value) where T:new()=>value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined?new T():JsonSerializer.Deserialize<T>(value.GetRawText(),Options)??new T();
    async Task<ApiResult> Get(string path){var r=await Api.Get(supervisor.Url,path,20);if(!r.Ok)throw new SkillsException(r);return r;}
    async Task<ApiResult> Post(string path,object body){var r=await Api.PostJson(supervisor.Url,path,body,30);if(!r.Ok)throw new SkillsException(r);return r;}
    public async Task<AnalysisProfiles> Profiles()=>Parse<AnalysisProfiles>((await Get("/api/analysis/profiles")).Root);
    public async Task<AnalysisProfile> Profile(string id)=>Parse<AnalysisProfile>((await Get("/api/analysis/profile?id="+Uri.EscapeDataString(id))).Prop("profile"));
    public async Task<AnalysisProfile> Save(AnalysisProfile p)=>Parse<AnalysisProfile>((await Post("/api/analysis/profile",new{id=p.Id,revision=p.Revision,enabled=p.Enabled,skills=Array.ConvertAll(p.Skills,s=>new{id=s.Id}),providers=Array.ConvertAll(p.Providers,d=>new{skillId=d.SkillId,label=d.Label})})).Prop("profile"));
    public async Task<AnalysisRun> Start(string id,string question,string key)=>Parse<AnalysisRun>((await Post("/api/analysis/runs",new{profileId=id,question,idempotencyKey=key})).Prop("run"));
    public async Task<AnalysisRun> Run(string id)=>Parse<AnalysisRun>((await Get("/api/analysis/run?id="+Uri.EscapeDataString(id))).Prop("run"));
    public async Task<AnalysisRun> Cancel(string id)=>Parse<AnalysisRun>((await Post("/api/analysis/cancel",new{runId=id})).Prop("run"));
    public async Task<AnalysisRun[]> Runs(string id)=>(await Get("/api/analysis/runs?profileId="+Uri.EscapeDataString(id))).Prop("items").Deserialize<AnalysisRun[]>(Options)??Array.Empty<AnalysisRun>();
}
