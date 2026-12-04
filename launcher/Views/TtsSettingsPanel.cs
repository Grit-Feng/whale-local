using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using NAudio.CoreAudioApi;

namespace WhaleLauncher.Views;

public sealed class TtsSettingsPanel : UserControl
{
    readonly StackPanel panel=new();
    readonly TextBox model=new(),voice=new(),instructions=new(),search=new();
    readonly NumberField synthTimeout=new(){Text="20",Width=140,HorizontalAlignment=HorizontalAlignment.Left,Minimum=5,Maximum=90,Fallback=20,Label="语音合成最长等待"};
    readonly ComboBox models=new(),voices=new(),provider=new();
    readonly SecretField key=new();
    readonly TextBlock status=new(){TextWrapping=TextWrapping.Wrap};
    readonly TextBlock keyStatus=new(){TextWrapping=TextWrapping.Wrap,Visibility=Visibility.Collapsed};
    readonly string root,file;
    string providerId="breezeblue";
    string keyFile=>SpeechProviders.KeyFile(root,providerId);
    Dictionary<string,SpeechProfile> profiles=new();
    Dictionary<string,string> modelVoices=new();
    BreezeSpeech.Choice[] remoteVoices=Array.Empty<BreezeSpeech.Choice>();
    string voiceModel="";
    readonly Dictionary<string,string> draftKeys=new();
    CancellationTokenSource requests=new();
    bool loading;
    public TtsSettingsPanel(RuntimeSupervisor sup, bool previewOnly=false)
    {
        root=sup.BaseDir;file=Path.Combine(root,"data","voice-send.json");
        Content=panel;Panel current=panel;
        Card("语音合成（TTS）：模型与音色","选择语音厂商后填写对应的 Key。各厂商独立保存模型、音色和密钥；合成使用该厂商账户额度。");
        provider.ItemsSource=SpeechProviders.All;
        Add("语音厂商",provider);
        
        Button("打开当前厂商的 Key 页面",_=>{
            Process.Start(new ProcessStartInfo(SpeechProviders.Get(providerId).KeyUrl){UseShellExecute=true});return Task.CompletedTask;
        },null,flat:false);
        Add("当前厂商 API Key",key);
        var keyRow=new WrapPanel{Margin=new Thickness(0,10,0,0)};
        keyRow.Children.Add(Button("测试 API Key 连接",async token=>{
            ShowResult(keyStatus,"正在测试 API Key（最多 15 秒）…","Accent");
            var result=await SpeechProviders.CheckKey(providerId,string.IsNullOrWhiteSpace(key.Password)?BreezeSpeech.LoadKey(keyFile):key.Password,token);
            token.ThrowIfCancellationRequested();ShowResult(keyStatus,result.Message,result.Available?"Ok":"Bad");
        },keyStatus,flat:true));
        current.Children.Add(keyRow);
        current.Children.Add(keyStatus);
        var voicesGrid=new Grid{Margin=new Thickness(0,8,0,0)};
        voicesGrid.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        voicesGrid.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        var modelBox=Field("语音模型",models);modelBox.Margin=new Thickness(0,0,12,0);voicesGrid.Children.Add(modelBox);
        var voiceBox=Field("回复音色",voices);voiceBox.Margin=new Thickness(0);Grid.SetColumn(voiceBox,1);voicesGrid.Children.Add(voiceBox);
        current.Children.Add(voicesGrid);
        Add("语气指令（可选）",instructions);
        var searchRow=new Grid{Margin=new Thickness(0,8,0,0)};
        searchRow.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        searchRow.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});
        var searchBox=Field("搜索其他音色（可选）",search);searchBox.Margin=new Thickness(0,0,12,0);searchRow.Children.Add(searchBox);
        var read=Button("读取模型和音色",async token=>{
            string selectedProvider=providerId;
            string secret=string.IsNullOrWhiteSpace(key.Password)?BreezeSpeech.LoadKey(keyFile):key.Password;
            var modelOptions=await SpeechProviders.Catalog(selectedProvider,secret,false,"",token);
            token.ThrowIfCancellationRequested();
            string selectedModel=model.Text.Trim();
            var voiceOptions=await SpeechProviders.Catalog(selectedProvider,secret,true,"",token,model:selectedModel);
            token.ThrowIfCancellationRequested();
            if(model.Text.Trim()!=selectedModel)return;
            remoteVoices=voiceOptions;BindChoices(models,modelOptions,model,false);BindChoices(voices,remoteVoices,voice,true);
            status.Text="已读取模型和音色。";
        },null,flat:true);
        read.VerticalAlignment=VerticalAlignment.Bottom;Grid.SetColumn(read,1);searchRow.Children.Add(read);
        current.Children.Add(searchRow);
        models.SelectionChanged+=(_,_)=>{if(models.SelectedItem is BreezeSpeech.Choice c)SelectModel(c.Id);};
        voices.SelectionChanged+=(_,_)=>{if(voices.SelectedItem is BreezeSpeech.Choice c)voice.Text=c.Id;};
        model.LostKeyboardFocus+=(_,_)=>{SelectModel(model.Text.Trim());BindChoices(models,models.Items.Cast<BreezeSpeech.Choice>().ToArray(),model,false);};
        voice.LostKeyboardFocus+=(_,_)=>BindChoices(voices,voices.Items.Cast<BreezeSpeech.Choice>().ToArray(),voice,true);
        search.TextChanged+=(_,_)=>{if(!loading)BindChoices(voices,remoteVoices,voice,true);};
        var advanced=new StackPanel{Visibility=Visibility.Collapsed,Margin=new Thickness(0,4,0,0)};
        current.Children.Add(advanced);
        AddAction(Button("高级：手动填写模型 / 音色 ID",_=>{advanced.Visibility=advanced.Visibility==Visibility.Visible?Visibility.Collapsed:Visibility.Visible;return Task.CompletedTask;},null,flat:true));
        AddTo(advanced,"模型 ID",model);AddTo(advanced,"音色 ID",voice);
        AddAction(Button("合成测试（不发送微信）", async token => {
            string secret=string.IsNullOrWhiteSpace(key.Password)?BreezeSpeech.LoadKey(keyFile):key.Password;
            string folder=Path.Combine(root,"data","voice-preview");Directory.CreateDirectory(folder);
            string output=Path.Combine(folder,Guid.NewGuid().ToString("N")+".wav");
            await SpeechProviders.Generate(providerId,secret,model.Text.Trim(),voice.Text.Trim(),"你好，这是语音合成测试。",instructions.Text,output,token,limit:TimeSpan.FromSeconds(synthTimeout.TryRead(out var seconds)?seconds:20));
            ShowResult(keyStatus,"合成成功，音频已保存到："+output,"Ok");
        },keyStatus,flat:true));

        Add("语音合成最长等待（5～90 秒）",synthTimeout);
        AddAction(Button("保存 TTS 配置",_=>{Save();return Task.CompletedTask;},null,flat:true,"Primary"));
        current.Children.Add(status);
        // 离屏预览只构造界面，避免枚举本机设备或读取语音凭据。
        if(!previewOnly) Load();
        advanced.Visibility=providerId=="volcengine"?Visibility.Visible:Visibility.Collapsed;
        provider.SelectionChanged+=(_,_)=>{
            if(loading||provider.SelectedItem is not SpeechProviders.Provider p||p.Id==providerId)return;
            RememberProfile();draftKeys[providerId]=key.Password;
            requests.Cancel();requests.Dispose();requests=new();
            loading=true;
            try {
                providerId=p.Id;key.SetContext(providerId,!string.IsNullOrWhiteSpace(BreezeSpeech.LoadKey(keyFile)));key.Password=draftKeys.GetValueOrDefault(providerId,"");
                search.Clear();ApplyProfile();advanced.Visibility=providerId=="volcengine"?Visibility.Visible:Visibility.Collapsed;keyStatus.Visibility=Visibility.Collapsed;
                status.Text="已切换到 "+p.Name+" · 未保存";
            } finally {loading=false;}
        };
        key.PasswordChanged+=(_,_)=>{
            if(loading||string.IsNullOrWhiteSpace(key.Password))return;
            BindChoices(models,models.Items.Cast<BreezeSpeech.Choice>().ToArray(),model,false);
            BindChoices(voices,voices.Items.Cast<BreezeSpeech.Choice>().ToArray(),voice,true);
            ShowResult(keyStatus,"Key 已填写 · 未保存","Muted");
        };
        Unloaded+=(_,_)=>{requests.Cancel();draftKeys.Clear();key.Clear();};
        Loaded+=(_,_)=>{if(requests.IsCancellationRequested){requests.Dispose();requests=new();}if(!previewOnly)Load();};
        IsVisibleChanged+=(_,_)=>{
            if(!IsVisible){requests.Cancel();return;}
            if(requests.IsCancellationRequested){requests.Dispose();requests=new();}
            if(!previewOnly)Load();advanced.Visibility=providerId=="volcengine"?Visibility.Visible:Visibility.Collapsed;
        };
        // 一张卡 = H2 小标题 + 说明 + 一组字段，间距和其它页的卡片一致
        void Card(string heading,string hint=null)
        {
            var card=new Border{Padding=new Thickness(20,18,20,18),Margin=new Thickness(0,0,0,16)};
            card.SetResourceReference(StyleProperty,"Card");
            var inner=new StackPanel();card.Child=inner;
            var title=new TextBlock{Text=heading,Margin=new Thickness(0,0,0,2)};
            title.SetResourceReference(StyleProperty,"H2");inner.Children.Add(title);
            
            panel.Children.Add(card);current=inner;
        }
        StackPanel Field(string label,Control control)
        {
            var box=new StackPanel{Margin=new Thickness(0,8,0,0)};
            var caption=new TextBlock{Text=label,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,0,0,4)};
            caption.SetResourceReference(StyleProperty,"Small");box.Children.Add(caption);
            // Explicitly retain the application's input styles for code-built controls.
            control.SetResourceReference(StyleProperty,control is TextBox ? typeof(TextBox) : control.GetType());
            box.Children.Add(control);
            return box;
        }
        void Add(string label,Control control)=>current.Children.Add(Field(label,control));
        void AddTo(Panel target,string label,Control control)
        {
            var field=Field(label,control);if(target is StackPanel)target.Children.Add(field);
        }
        // Standalone actions need spacing; flat buttons inside rows retain their row layout.
        void AddAction(Button button)
        {
            button.Margin = new Thickness(0, 10, 0, 0);
            current.Children.Add(button);
        }
        Button Button(string label,Func<CancellationToken,Task> action,TextBlock feedback=null,bool flat=false,string style="Ghost")
        {
            var button=new Button{Content=label,MinHeight=36,HorizontalAlignment=HorizontalAlignment.Left};
            button.Margin=new Thickness(0,flat?0:10,0,0);
            button.SetResourceReference(StyleProperty,style);
            button.Click+=async(_,_)=>{
                button.IsEnabled=false;
                var output=feedback??status;
                try{await action(requests.Token);}catch(OperationCanceledException){ShowResult(output,"页面已离开，操作取消","Muted");}catch(Exception ex){ShowResult(output,ex.Message,"Bad");}
                finally{button.IsEnabled=true;}
            };
            if(!flat)current.Children.Add(button);
            return button;
        }
    }

    static void ShowResult(TextBlock target,string text,string tone)
    {
        if(tone=="Bad")SaveFeedback.Failed();target.Text=text;target.Visibility=Visibility.Visible;target.SetResourceReference(TextBlock.ForegroundProperty,tone);
    }

    void BindChoices(ComboBox combo,BreezeSpeech.Choice[] options,TextBox field,bool isVoice)
    {
        var defaults=SpeechProviders.Defaults(providerId);
        string id=string.IsNullOrWhiteSpace(field.Text)?(isVoice?defaults.Voice:defaults.Model):field.Text.Trim();
        var choices=SpeechProviders.Choices(providerId,options,id,isVoice,model.Text);
        if(isVoice&&!string.IsNullOrWhiteSpace(search.Text))choices=choices.Where(c=>c.Id==id||(c.Name??"").Contains(search.Text.Trim(),StringComparison.OrdinalIgnoreCase)||c.Id.Contains(search.Text.Trim(),StringComparison.OrdinalIgnoreCase)).ToArray();
        combo.ItemsSource=choices;combo.SelectedItem=choices.First(c=>c.Id==id);field.Text=id;
    }
    void SelectModel(string selected)
    {
        if(string.IsNullOrWhiteSpace(selected))return;
        model.Text=selected;
        if(providerId=="siliconflow"&&voiceModel!=selected) {
            modelVoices[voiceModel]=voice.Text.Trim();
            string previous=voice.Text.Trim();
            string suffix=previous.StartsWith(voiceModel+":",StringComparison.Ordinal)?previous.Substring(voiceModel.Length+1):"claire";
            voice.Text=modelVoices.GetValueOrDefault(selected,selected+":"+suffix);
            remoteVoices=Array.Empty<BreezeSpeech.Choice>();
            voiceModel=selected;BindChoices(voices,remoteVoices,voice,true);
        }
        voiceModel=selected;
        instructions.IsEnabled=providerId!="volcengine"&&providerId!="minimax"&&!(providerId=="siliconflow"&&selected==SpeechProviders.MossModel);
    }
    void RememberProfile()
    {
        modelVoices[model.Text.Trim()]=voice.Text.Trim();
        profiles[providerId]=new(){Model=model.Text.Trim(),Voice=voice.Text.Trim(),Instructions=instructions.Text.Trim(),ModelVoices=new(modelVoices)};
    }
    void ApplyProfile()
    {
        var value=profiles.GetValueOrDefault(providerId)??SpeechProviders.Defaults(providerId);
        model.Text=value.Model;voice.Text=value.Voice;instructions.Text=value.Instructions;
        modelVoices=new(value.ModelVoices??new());voiceModel=model.Text;
        remoteVoices=Array.Empty<BreezeSpeech.Choice>();
        BindChoices(models,null,model,false);BindChoices(voices,null,voice,true);
        SelectModel(model.Text);
    }

    public string SavedVolcengineKey() => BreezeSpeech.LoadKey(SpeechProviders.KeyFile(root,"volcengine"));
    void Load()
    {
        loading=true;
        try {
            var saved=File.Exists(file)?AutoVoiceSettings.Load(root):new AutoVoiceSettings();
            providerId=SpeechProviders.Get(saved.Provider).Id;profiles=new(saved.Profiles??new());
            var previous=profiles.GetValueOrDefault(providerId);
            profiles[providerId]=new(){Model=saved.Model,Voice=saved.Voice,Instructions=saved.Instructions,ModelVoices=previous?.ModelVoices??new()};
            provider.SelectedItem=SpeechProviders.Get(providerId);key.Clear();key.SetContext(providerId,!string.IsNullOrWhiteSpace(BreezeSpeech.LoadKey(keyFile)));draftKeys.Clear();
            synthTimeout.Text=saved.SynthTimeoutSec.ToString(CultureInfo.InvariantCulture);ApplyProfile();
        } catch { status.Text="读取语音合成配置失败，请检查本地配置文件。"; }
        finally {loading=false;}
    }
    void Save()
    {
        if(!synthTimeout.TryRead(out var seconds))throw new Exception(synthTimeout.ErrorText);
        if(string.IsNullOrWhiteSpace(model.Text)||string.IsNullOrWhiteSpace(voice.Text))throw new Exception("请填写模型和音色 ID");
        if(SecretField.IsPlaceholder(key.Password))throw new Exception("密钥占位符不能保存，请填写新 Key 或留空保留。");
        BreezeSpeech.SaveKey(keyFile,key.Password);
        if(string.IsNullOrWhiteSpace(BreezeSpeech.LoadKey(keyFile)))throw new Exception("请配置 "+SpeechProviders.Get(providerId).Name+" Key");
        RememberProfile();var chosen=profiles[providerId];
        AutoVoiceSettings.Update(root,value=>{
            value.Profiles??=new();
            if(!value.Profiles.ContainsKey(value.Provider))value.Profiles[value.Provider]=new(){Model=value.Model,Voice=value.Voice,Instructions=value.Instructions};
            value.Provider=providerId;value.Address=SpeechProviders.Get(providerId).BaseUrl;
            value.Model=chosen.Model;value.Voice=chosen.Voice;value.Instructions=chosen.Instructions;value.SynthTimeoutSec=seconds;
            value.Profiles??=new();value.Profiles[providerId]=chosen;
        });
        key.MarkSaved(!string.IsNullOrWhiteSpace(BreezeSpeech.LoadKey(keyFile)));draftKeys[providerId]="";status.Text="语音合成配置已保存。";SaveFeedback.Saved();
    }
}
