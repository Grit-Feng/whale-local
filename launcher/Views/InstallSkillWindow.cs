#nullable enable annotations
using System;
using System.ComponentModel;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;

namespace WhaleLauncher.Views;

public sealed class InstallSkillWindow : UserControl
{
    readonly SkillsClient client;
    readonly StackPanel body=new();
    readonly TextBlock steps=SkillUi.Text(""),error;
    public WorkspaceDrawer Frame { get; }
    public event Action<string>? ConfigureRequested;
    bool active=true;int generation;
    readonly Button back,next;
    readonly ComboBox source=new(){ItemsSource=new[]{"SkillHub","本地技能包","安装说明"},SelectedIndex=0};
    readonly TextBox address=new(){Text="https://data-agent.lzzg365.com"},skillId=new(){Text="qn-qw-account-forbidden"},localPath=new();
    readonly TextBox instructions=SkillUi.Multiline("",140);
    readonly SecretField key=new();
    SkillInspection? inspection;
    int step=1;
    bool busy,installing;
    public string? InstalledId { get; private set; }
    public InstallSkillWindow(SkillsClient client)
    {
        this.client=client;Frame=new WorkspaceDrawer("安装技能");Content=Frame;error=Frame.Status;Frame.Body.Content=body;Frame.HeaderExtra.Children.Add(steps);steps.Margin=new Thickness(0,18,0,0);
        back=SkillUi.Button("上一步",()=>{if(step>1){step--;Render();}});next=SkillUi.AsyncButton("下一步",Advance,true);Frame.SetActions(next);Frame.Busy=()=>installing;Frame.DeactivateContent=Deactivate;
        source.SelectionChanged+=(_,_)=>{if(step==1)Render();};Unloaded+=(_,_)=>{if(!installing)Deactivate();};Render();
    }
    public void Deactivate(){active=false;generation++;key.Clear();instructions.Clear();}
    public bool TryClose()=>Frame.RequestClose();
    void Render()
    {
        body.Children.Clear();error.Text="";if(step==2){back.Margin=new Thickness(0,0,0,14);body.Children.Add(back);}
        steps.Text=$"{(step==1?"●":"①")} 选择来源     {(step==2?"●":"②")} 确认与配置     {(step==3?"●":"③")} 完成";
        back.Visibility=step==2?Visibility.Visible:Visibility.Collapsed;
        next.Content=step==1?"下一步":step==2?"安装技能":"配置技能";
        if(step==1)
        {
            var sources=new WrapPanel{Margin=new Thickness(0,0,0,14)};
            for(int i=0;i<3;i++){int index=i;sources.Children.Add(SkillUi.Button(new[]{"SkillHub","本地技能包","安装说明"}[i],()=>source.SelectedIndex=index,source.SelectedIndex==i));}
            body.Children.Add(sources);
            if(source.SelectedIndex==0){SkillUi.Field(body,"技能仓库地址",address);SkillUi.Field(body,"技能 ID",skillId);}
            else if(source.SelectedIndex==1)
            {
                SkillUi.Field(body,"本地技能包目录",localPath,"选择包含 SKILL.md 和 manifest.json 的目录。仅支持已接入的工具适配器；不执行包中的任意脚本。");
                body.Children.Add(SkillUi.Button("选择技能文件包",()=>{var picker=new OpenFolderDialog{Title="选择技能包目录"};if(picker.ShowDialog(Window.GetWindow(this))==true)localPath.Text=picker.FolderName;}));
            }
            else
            {
                SkillUi.Field(body,"安装说明",instructions,"粘贴技能来源、名称和安装步骤。凭据请在下一步单独填写。先识别来源与步骤，不执行粘贴的命令。");
                body.Children.Add(SkillUi.Button("填入不含凭据的示例",()=>instructions.Text="来源：Data Agent SkillHub\n安装：skillhub install qn-qw-account-forbidden\n验证：skillhub list\n使用：按 SKILL.md 调用 skillhub run 查询。"));
            }
        }
        else if(step==2 && inspection!=null)
        {
            var summary=new StackPanel();summary.Children.Add(SkillUi.Text(inspection.Skill.Name,"H2"));SkillUi.Gap(summary);
            summary.Children.Add(SkillUi.Text(inspection.Skill.Provider+" · "+inspection.Skill.Id));SkillUi.Gap(summary);
            summary.Children.Add(SkillUi.Text(inspection.Skill.Description));SkillUi.Gap(summary);
            summary.Children.Add(SkillUi.Text("版本："+(inspection.Skill.Version??"来源未声明")));
            summary.Children.Add(SkillUi.Text("依赖工具："+(inspection.Requirements.Length>0?string.Join("、",inspection.Requirements):"无额外依赖")));body.Children.Add(SkillUi.Card(summary));
            if(inspection.Warnings.Length>0){body.Children.Add(SkillUi.Text(string.Join("\n",inspection.Warnings)));SkillUi.Gap(body);}
            SkillUi.Field(body,"Data Agent API Key",key,"凭据单独配置，不写入技能说明和调用记录。安装前需填写有效凭据，用于读取并验证远程技能包。");
        }
        else if(step==3)
        {
            SkillUi.Gap(body,30);body.Children.Add(SkillUi.Text("✓ 安装完成","H2"));SkillUi.Gap(body,20);
            body.Children.Add(SkillUi.Text("已停用"));
        }
    }
    async Task Advance()
    {
        if(busy||!active)return;if(step==3){ConfigureRequested?.Invoke(InstalledId!);return;}
        int request=++generation;
        busy=true;body.IsEnabled=false;next.IsEnabled=false;back.IsEnabled=false;error.Text=step==1?"正在检查来源与技能说明…":"正在安装技能，请稍候…";
        try
        {
            if(step==1)
            {
                string text=source.SelectedIndex==0?skillId.Text.Trim():source.SelectedIndex==1?localPath.Text.Trim():instructions.Text.Trim();
                if(text.Length==0){error.Text="请填写技能来源。";return;}
                inspection=await client.Inspect(source.SelectedIndex==0?"skillhub":source.SelectedIndex==1?"local":"instructions",text,address.Text.Trim());
                if(request!=generation||!active)return;step=2;Render();
            }
            else
            {
                if(string.IsNullOrWhiteSpace(key.Password)){error.Text="请填写 Data Agent API Key 后安装。";return;}
                installing=true;var installed=await client.Install(inspection!.InspectionId,key.Password);InstalledId=installed.Id;key.MarkSaved(installed.CredentialConfigured);SaveFeedback.Saved("技能安装成功");if(request!=generation||!active)return;step=3;Render();
            }
        }
        catch(Exception ex){if(!active)return;SkillUi.Error(error,ex);if(step==2)error.Text+=" 如安装状态不明，请关闭向导并刷新技能库，避免重复安装。";}
        finally{busy=false;installing=false;if(active){body.IsEnabled=true;next.IsEnabled=true;back.IsEnabled=true;}}
    }
}
