using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;

namespace WhaleLauncher.Views;

// ASR uses the same voice.* configuration as the existing settings page and Python bridge.
public sealed class AsrSettingsPanel : Border
{
    readonly RuntimeSupervisor sup;
    readonly ConfigSaver saver;
    readonly CheckBox enabled = new() { Content = "识别收到的语音" };
    readonly ComboBox provider = new() { ItemsSource = new[] { "通义千问 Qwen", "火山引擎 · 豆包语音" }, SelectedIndex = 0 };
    readonly TextBox address = new(), model = new(), resource = new();
    readonly SecretField key = new();
    readonly NumberField timeout = new() { Minimum = 1000, Maximum = 300000, Fallback = 180000, Label = "识别超时" };
    readonly NumberField duration = new() { Minimum = 1, Maximum = 600, Fallback = 60, Label = "最长语音秒数" };
    readonly TextBlock status = new() { TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0,8,0,0) };
    bool loading, saving;int providerGeneration;
    string savedProvider = "qwen";bool savedHasKey;
    string ProviderId => provider.SelectedIndex == 1 ? "volcengine" : "qwen";
    public AsrSettingsPanel(RuntimeSupervisor supervisor, Func<string> volcKey, bool previewOnly)
    {
        sup = supervisor; saver = new ConfigSaver(sup);
        Padding = new Thickness(20,18,20,18); Margin = new Thickness(0,0,0,16); SetResourceReference(StyleProperty,"Card");
        var body = new StackPanel(); Child = body;
        var title = new TextBlock { Text = "语音识别（ASR）" }; title.SetResourceReference(StyleProperty,"H2"); body.Children.Add(title);
        enabled.SetResourceReference(StyleProperty,"DarkCheck");body.Children.Add(enabled);
        Add("识别厂商",provider); Add("API 地址",address); Add("识别模型",model); Add("资源 ID（火山引擎）",resource);
        Add("ASR API Key",key);
        var reuse = new Button { Content = "复用已填写或保存的火山 TTS Key", Margin=new Thickness(0,8,0,0), HorizontalAlignment=HorizontalAlignment.Left };reuse.SetResourceReference(StyleProperty,"Ghost");body.Children.Add(reuse);
        reuse.Click += (_,_) => { if(ProviderId!="volcengine"){status.Text="请先选择火山引擎识别厂商。";return;} var secret=volcKey(); if(string.IsNullOrWhiteSpace(secret)){status.Text="尚未填写或保存火山 TTS Key。";return;} key.Password=secret;status.Text="已填入火山 TTS Key，请保存 ASR 配置。"; };
        Add("识别最长等待（毫秒）",timeout);Add("语音最长时长（秒）",duration);
        var save = new Button { Content = "保存识别配置", Margin=new Thickness(0,12,0,0), HorizontalAlignment=HorizontalAlignment.Left };save.SetResourceReference(StyleProperty,"Primary");body.Children.Add(save);body.Children.Add(status);status.SetResourceReference(StyleProperty,"Small");
        save.Click += async (_,_) => { if(saving)return; saving=true;save.IsEnabled=false;try { await SaveAsync(); } catch {status.Text="识别配置保存失败，请检查本地服务。";}finally{saving=false;save.IsEnabled=true;} };
        provider.SelectionChanged += (_,_) => { if(loading)return;providerGeneration++;key.SetContext(ProviderId,ProviderId==savedProvider&&savedHasKey);bool volc=ProviderId=="volcengine";address.Text=volc?"https://openspeech.bytedance.com":"https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"; model.Text=volc?"bigmodel":"qwen3-asr-flash";resource.Text=volc?"volc.seedasr.auc":"";resource.IsEnabled=volc;timeout.Text=volc?"180000":"60000"; status.Text="识别厂商已切换 · 未保存"; };
        if(!previewOnly) Loaded += async (_,_) => await ReloadAsync();
        void Add(string label, Control field) { var caption=new TextBlock{Text=label,Margin=new Thickness(0,10,0,4)};caption.SetResourceReference(StyleProperty,"Small");body.Children.Add(caption);field.SetResourceReference(StyleProperty,field is TextBox ? typeof(TextBox) : field.GetType());body.Children.Add(field); }
    }
    static string Str(JsonElement obj,string name,string fallback="") => obj.ValueKind==JsonValueKind.Object&&obj.TryGetProperty(name,out var v)?v.ToString():fallback;
    public async Task ReloadAsync()
    {
        if(saving)return;int request=providerGeneration;
        try {
            var result=await sup.ReadConfigurationAsync("/api/config");if(request!=providerGeneration)return;if(!result.Ok){status.Text="读取识别配置失败："+Api.Message(result);return;}
            var config=result.Prop("config");if(!config.TryGetProperty("voice",out var value))return;
            loading=true;savedProvider=Str(value,"provider","qwen");provider.SelectedIndex=savedProvider=="volcengine"?1:0;
            enabled.IsChecked=Str(value,"enabled")=="True"||Str(value,"enabled")=="true";
            address.Text=Str(value,"baseUrl");model.Text=Str(value,"model");resource.Text=Str(value,"resourceId","volc.seedasr.auc");resource.IsEnabled=ProviderId=="volcengine";
            timeout.Text=Str(value,"timeoutMs","60000");duration.Text=Str(value,"maxSeconds","60");key.Clear();
            var secrets=result.Prop("secrets");savedHasKey=Str(secrets,"voice.apiKey").ToLowerInvariant()=="true";key.SetContext(savedProvider,savedHasKey);status.Text=savedHasKey?"识别 Key 已保存。":"尚未配置识别 Key。";
        } catch {status.Text="读取识别配置失败，请检查本地配置服务。";} finally {loading=false;}
    }
    async Task SaveAsync()
    {
        if(!timeout.TryRead(out var ms)||!duration.TryRead(out var seconds)){status.Text="请检查识别超时和语音时长。";return;}
        if(ProviderId!=savedProvider&&string.IsNullOrWhiteSpace(key.Password)){status.Text="切换厂商必须填写该厂商 Key，或显式复用火山 TTS Key。";return;}
        var patch=new Dictionary<string,object>{{"voice.enabled",enabled.IsChecked==true},{"voice.provider",ProviderId},{"voice.baseUrl",address.Text.Trim()},{"voice.model",model.Text.Trim()},{"voice.resourceId",resource.Text.Trim()},{"voice.timeoutMs",ms},{"voice.maxSeconds",seconds}};
        if(!string.IsNullOrWhiteSpace(key.Password))patch["voice.apiKey"]=key.Password.Trim();
        var submitted=key.Password;var scope=ProviderId;var result=await saver.SaveAsync(()=>patch);if(!result.Ok){status.Text=Api.Message(result);return;}
        savedProvider=scope;savedHasKey=savedHasKey||submitted.Length>0;key.ConfirmSaved(scope,submitted,savedHasKey);status.Text="识别配置已保存。";
    }
}
