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

public sealed class VoiceSendPage : UserControl
{
    readonly CheckBox experimental=new(){Content="启用语音发送（实验性）",IsChecked=false};
    readonly StackPanel panel=new();
    readonly NumberField probability=new(){Text="25",Minimum=0,Maximum=100,Fallback=25,Label="概率"};
    readonly ComboBox shortcut=new(){IsEditable=true,Text="Ctrl+Alt"},devices=new();
    readonly CheckBox groups=new(){Content="群聊",IsChecked=true},privates=new(){Content="私聊",IsChecked=true};
    readonly TextBlock status=new(){TextWrapping=TextWrapping.Wrap};
    readonly TextBlock testStatus=new(){TextWrapping=TextWrapping.Wrap,Visibility=Visibility.Collapsed};
    readonly string root,file;
    AutoVoiceSettings saved=new();
    CancellationTokenSource requests=new();
    bool loading;
    bool testing;
    sealed record Device(string Id,string Name){public override string ToString()=>Name;}

    public VoiceSendPage(RuntimeSupervisor sup, bool previewOnly = false)
    {
        root=sup.BaseDir;file=Path.Combine(root,"data","voice-send.json");
        SetResourceReference(ForegroundProperty,"Text");
        UseLayoutRounding=true;

        // 和其它页同一套骨架：固定页头（H1 + 右侧按钮）+ 整页一个滚动条
        var page=new Grid{Margin=new Thickness(24)};
        page.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});
        page.RowDefinitions.Add(new RowDefinition{Height=new GridLength(1,GridUnitType.Star)});

        var header=new DockPanel{LastChildFill=false,Margin=new Thickness(0,0,0,20)};
        var titleGroup=new StackPanel{Margin=new Thickness(0,0,20,0)};
        var title=new TextBlock{Text="语音发送"};
        title.SetResourceReference(StyleProperty,"H1");titleGroup.Children.Add(title);
        DockPanel.SetDock(titleGroup,Dock.Left);header.Children.Add(titleGroup);
        var actions=new StackPanel{Orientation=Orientation.Horizontal};
        DockPanel.SetDock(actions,Dock.Right);header.Children.Add(actions);
        var reload=new Button{Content="⟳ 刷新"};
        reload.SetResourceReference(StyleProperty,"Ghost");
        reload.Click+=(_,_)=>{Load();status.Text="已重新读取本机配置。";};
        var saveAll=new Button{Content="保存语音配置",Margin=new Thickness(0,0,10,0)};saveAll.SetResourceReference(StyleProperty,"Primary");saveAll.Click+=(_,_)=>{try{Save();}catch(Exception ex){ShowResult(status,ex.Message,"Bad");}};actions.Children.Add(saveAll);
        actions.Children.Add(reload);
        Grid.SetRow(header,0);page.Children.Add(header);

        var scroll=new ScrollViewer{VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled,FocusVisualStyle=null};
        Grid.SetRow(scroll,1);page.Children.Add(scroll);
        var body=new StackPanel{Margin=new Thickness(0,0,8,0)};
        scroll.Content=body;
        Content=page;

        Panel current=panel;
        Button driverButton=null;

        body.Children.Add(panel);
        Card("语音设置");experimental.SetResourceReference(StyleProperty,"DarkCheck");current.Children.Add(experimental);        var pair=new Grid{Margin=new Thickness(0,8,0,0)};
        pair.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(150)});
        pair.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        probability.Width=100;probability.HorizontalAlignment=HorizontalAlignment.Left;
        var chance=Field("随机概率（0～100%）",probability);pair.Children.Add(chance);
        shortcut.ItemsSource=new[]{"RightAlt","Ctrl+Tab","Ctrl+Alt","Alt+=","Ctrl+Shift+F11","F11"};
        shortcut.Width=220;shortcut.HorizontalAlignment=HorizontalAlignment.Left;
        var hotkey=Field("微信录音快捷键",shortcut);Grid.SetColumn(hotkey,1);hotkey.Margin=new Thickness(12,8,0,0);pair.Children.Add(hotkey);
        current.Children.Add(pair);        var scopes=new WrapPanel{Margin=new Thickness(0,4,0,0)};
        groups.Margin=new Thickness(0,0,24,0);scopes.Children.Add(groups);scopes.Children.Add(privates);current.Children.Add(scopes);
        Card("声卡选择");
        var deviceRow=new Grid{Margin=new Thickness(0,8,0,0)};
        deviceRow.ColumnDefinitions.Add(new ColumnDefinition{Width=new GridLength(1,GridUnitType.Star)});
        deviceRow.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});
        var deviceBox=Field("虚拟声卡播放端",devices);deviceBox.Margin=new Thickness(0,0,12,0);deviceRow.Children.Add(deviceBox);
        var refresh=Button("刷新声卡",_=>{RefreshDevices();return Task.CompletedTask;},null,flat:true);
        refresh.VerticalAlignment=VerticalAlignment.Bottom;Grid.SetColumn(refresh,1);deviceRow.Children.Add(refresh);
        current.Children.Add(deviceRow);
        driverButton=Button("安装 VB-CABLE 官方驱动",_=>{
            string exe=Path.Combine(root,"VB-CABLE虚拟声卡","VBCABLE_Setup_x64.exe");
            // 兼容 4.0.4 及更早安装位置（老安装包把它埋在 runtime\vb-cable）
            if(!File.Exists(exe))exe=Path.Combine(root,"runtime","vb-cable","VBCABLE_Setup_x64.exe");
            if(!File.Exists(exe))throw new Exception("找不到驱动安装程序：安装目录\\VB-CABLE虚拟声卡\\VBCABLE_Setup_x64.exe；也可以从 https://vb-audio.com/Cable/ 下载");
            VbCablePackage.Validate(Path.GetDirectoryName(exe));
            Process.Start(new ProcessStartInfo(exe){UseShellExecute=true,Verb="runas"});
            status.Text="完成官方安装并按提示重启后刷新声卡。VB-CABLE 为 VB-Audio Donationware，可向官方捐赠。";
            return Task.CompletedTask;
        });        current.Children.Add(VoiceSendGuide.Create(()=>{driverButton.BringIntoView();driverButton.Focus();}));
        Card("声卡测试");
        current.Children.Add(Button("检查声卡连接（不发送）",_=>{CheckAudioRouting();return Task.CompletedTask;},testStatus,flat:true));
        var saveRow=new WrapPanel{Margin=new Thickness(0,10,0,0)};
        saveRow.Children.Add(Button("发送测试语音到文件传输助手",async token=>{
            if(experimental.IsChecked!=true){ShowResult(testStatus,"请先启用语音发送，再发送测试语音。","Warn");return;}
            if(testing){testStatus.Text="测试正在进行，请等待结果";return;}
            testing=true;
            try
            {
                Save(false);ShowResult(testStatus,"正在给文件传输助手发送测试语音…","Accent");
                string message=await VoiceSendTest.Run(root,token);
                ShowResult(testStatus,message,message.StartsWith("测试发送失败")?"Bad":"Warn");
            }
            finally{testing=false;}
        },testStatus,flat:true));
        current.Children.Add(saveRow);        current.Children.Add(testStatus);

        current.Children.Add(status);
        foreach(var result in new[]{testStatus,status})
        {
            result.SetResourceReference(StyleProperty,"Label");
            result.Margin=new Thickness(0,6,0,0);
            result.SetResourceReference(ForegroundProperty,"Muted");
        }
        // 离屏预览只构造界面，避免枚举本机设备或读取语音凭据。
        if(!previewOnly) Load();
        experimental.Checked+=Toggle;experimental.Unchecked+=Toggle;
        devices.SelectionChanged+=(_,_)=>{if(!loading&&devices.IsKeyboardFocusWithin&&(devices.SelectedItem as Device)?.Id!=saved.Device)status.Text="声卡选择已修改，请点击页头“保存语音配置”。";};
        Unloaded+=(_,_)=>requests.Cancel();
        Loaded+=(_,_)=>{if(requests.IsCancellationRequested){requests.Dispose();requests=new();}if(!previewOnly)Load();};

        TextBlock Note(string text)
        {
            var note=new TextBlock{Text=text,TextWrapping=TextWrapping.Wrap,LineHeight=19,Margin=new Thickness(0,6,0,2)};
            note.SetResourceReference(StyleProperty,"Small");return note;
        }
        // 一张卡 = H2 小标题 + 说明 + 一组字段，间距和其它页的卡片一致
        void Card(string heading,string hint=null)
        {
            var card=new Border{Padding=new Thickness(20,18,20,18),Margin=new Thickness(0,0,0,16)};
            card.SetResourceReference(StyleProperty,"Card");
            var inner=new StackPanel();card.Child=inner;
            var title=new TextBlock{Text=heading,Margin=new Thickness(0,0,0,2)};
            title.SetResourceReference(StyleProperty,"H2");inner.Children.Add(title);
            if(hint!=null)inner.Children.Add(Note(hint));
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
        Button Button(string label,Func<CancellationToken,Task> action,TextBlock feedback=null,bool flat=false,string style="Ghost")
        {
            var button=new Button{Content=label,MinHeight=36,HorizontalAlignment=HorizontalAlignment.Left};
            button.Margin=new Thickness(0,flat?0:10,0,0);
            button.SetResourceReference(StyleProperty,style);
            button.Click+=async(_,_)=>{
                button.IsEnabled=false;
                var output=feedback??status;
                try{await action(experimental.IsChecked==true?requests.Token:CancellationToken.None);}catch(OperationCanceledException){ShowResult(output,"实验功能已关闭或页面已离开，操作取消","Muted");}catch(Exception ex){ShowResult(output,ex.Message,"Bad");}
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

    void Toggle(object sender,RoutedEventArgs args)
    {
        if(loading)return;
        bool on=experimental.IsChecked==true;
        try
        {
            saved=AutoVoiceSettings.Update(root,current=>current.Enabled=on);SaveFeedback.Saved(on?"语音发送已开启":"语音发送已关闭");
            if(!on){requests.Cancel();AutoVoiceSettings.CancelJobs(root);status.Text="语音发送已关闭，仍可配置声卡。";}
            else
            {
                if(requests.IsCancellationRequested){requests.Dispose();requests=new();}
                panel.Visibility=Visibility.Visible;RefreshDevices();
                devices.SelectedItem=devices.Items.Cast<Device>().FirstOrDefault(d=>d.Id==saved.Device);
                status.Text="语音发送已开启。";
            }
        }
        catch(Exception ex)
        {
            loading=true;experimental.IsChecked=saved.Enabled;loading=false;
            panel.Visibility=Visibility.Visible;
            MessageBox.Show("实验开关未保存："+ex.Message,"语音发送");
        }
    }
    void CheckAudioRouting()
    {
        using var audio=new MMDeviceEnumerator();using var output=audio.GetDefaultAudioEndpoint(DataFlow.Render,Role.Multimedia);using var input=audio.GetDefaultAudioEndpoint(DataFlow.Capture,Role.Multimedia);using var communications=audio.GetDefaultAudioEndpoint(DataFlow.Capture,Role.Communications);
        var selected=(devices.SelectedItem as Device)?.Name??"未选择";
        bool ready=input.FriendlyName.Contains("CABLE Output",StringComparison.OrdinalIgnoreCase)&&communications.FriendlyName.Contains("CABLE Output",StringComparison.OrdinalIgnoreCase)&&selected.Contains("CABLE Input",StringComparison.OrdinalIgnoreCase)&&!output.FriendlyName.Contains("CABLE Input",StringComparison.OrdinalIgnoreCase);
        ShowResult(testStatus,"系统输出："+output.FriendlyName+"\n默认输入："+input.FriendlyName+"\n通信输入："+communications.FriendlyName+"\n助手播放端："+selected+"\n"+(ready?"声卡选择匹配教程；仍需核对微信快捷键和前台会话。":"声卡设置不匹配，请打开“配置帮助”核对设备。"),ready?"Ok":"Warn");
    }
    void RefreshDevices()
    {
        var selected=(devices.SelectedItem as Device)?.Id;
        using var e=new MMDeviceEnumerator();
        devices.ItemsSource=e.EnumerateAudioEndPoints(DataFlow.Render,DeviceState.Active).Select(d=>{var item=new Device(d.ID,d.FriendlyName);d.Dispose();return item;}).ToArray();
        devices.SelectedItem=devices.Items.Cast<Device>().FirstOrDefault(d=>d.Id==selected);
    }
    void Load()
    {
        loading=true;
        try
        {
            saved=File.Exists(file)?AutoVoiceSettings.Load(root):new AutoVoiceSettings();
            experimental.IsChecked=saved.Enabled;panel.Visibility=Visibility.Visible;
            groups.IsChecked=saved.Groups;privates.IsChecked=saved.Private;probability.Text=saved.Probability.ToString(CultureInfo.InvariantCulture);
            shortcut.Text=saved.RecordingHotkey;
            RefreshDevices();devices.SelectedItem=devices.Items.Cast<Device>().FirstOrDefault(d=>d.Id==saved.Device);
        }
        catch{saved=new();experimental.IsChecked=false;panel.Visibility=Visibility.Visible;}
        finally{loading=false;}
    }
    void Save(bool notify=true)
    {
        if(!probability.TryRead(out var chance))throw new Exception(probability.ErrorText);
        var hotkey=RecordingShortcut.Parse(shortcut.Text);
        if(devices.SelectedItem is not Device d)throw new Exception("请选择虚拟声卡");
        saved=AutoVoiceSettings.Update(root,value=>{
            value.Probability=chance;value.Groups=groups.IsChecked==true;value.Private=privates.IsChecked==true;
            value.Device=d.Id;value.RecordingHotkey=hotkey.Label;
        });
        shortcut.Text=hotkey.Label;if(notify)SaveFeedback.Saved();
        status.Text="已保存，微信录音快捷键："+hotkey.Label+"。";
    }
}
