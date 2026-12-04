#nullable enable annotations
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

namespace WhaleLauncher.Views;

public sealed class SkillsPage : UserControl
{
    readonly SkillsClient client;
    readonly Grid root=new();
    readonly StackPanel library=new(),records=new(),detailBody=new();
    readonly TextBlock status=SkillUi.Text(""),detailStatus,detailName,detailId;
    readonly TextBox search=new(){Width=280,ToolTip="搜索技能名称或 ID"};
    readonly ComboBox filter=new(){Width=130,ItemsSource=new[]{"全部状态","已启用","已停用","待配置"},SelectedIndex=0};
    readonly Button libraryTab,recordsTab,reportsTab,more;
    readonly StackPanel reports=new();
    readonly ScrollViewer reportsScroll;
    int reportsGeneration;
    readonly WorkspaceDrawer drawer;
    readonly DrawerHost drawerHost=new();
    readonly ScrollViewer libraryScroll,recordsScroll;
    readonly DispatcherTimer debounce=new(){Interval=TimeSpan.FromMilliseconds(300)};
    readonly StackPanel listHost=new(),recordHost=new();
    readonly SecretField key=new();
    readonly CheckBox privateScope=new(){Content="允许在私聊中使用"},groupScope=new(){Content="允许群聊调用"},ownerOnly=new(){Content="仅主人可调用"};
    readonly CheckBox restrictGroups=new(){Content="指定群聊调用"};
    readonly SkillGroupPicker groupAccounts=new("微信账号");
    readonly StackPanel allAccountSelection=new();
    readonly Button resolveLegacy;
    bool legacyGroupMode,groupModeEdited;
    readonly SkillGroupPicker groupPicker=new();
    readonly StackPanel groupEditor=new(),groupSelection=new();
    readonly TextBlock targetStatus=SkillUi.Text("");
    readonly Button refreshGroups;
    readonly SkillGroupPicker privateAccounts=new("微信账号");
    readonly StackPanel privateSelection=new();

    SkillTargets? targets;
    string scopeSkillId="";
    bool targetsLoading;
    int targetsGeneration;
    readonly TextBox question=SkillUi.Multiline("",110);
    readonly TextBox result=SkillUi.Multiline("",200);
    readonly Button save,run,enable,remove;
    readonly Dictionary<string,Button> detailTabs=new();
    SkillDetail? selected;
    string selectedTab="overview",mainTab="library";
    string? cursor;
    bool changing,detailBusy,loaded,recordsBusy;
    int listGeneration,detailGeneration,recordsGeneration;
    public SkillsPage(RuntimeSupervisor supervisor)
    {
        client=new SkillsClient(supervisor);
        refreshGroups=SkillUi.AsyncButton("刷新群聊",()=>LoadTargets());
        resolveLegacy=SkillUi.Button("明确关闭群聊调用",()=>{legacyGroupMode=false;groupModeEdited=true;changing=true;groupScope.IsChecked=false;restrictGroups.IsChecked=false;changing=false;targetStatus.Text="保存后将关闭此技能的群聊调用。";UpdateScopeAvailability();});
        BuildGroupEditor();UseLayoutRounding=true;SetResourceReference(ForegroundProperty,"Text");Content=drawerHost;drawerHost.Workspace.Content=root;
        var page=new Grid{Margin=new Thickness(24)};root.Children.Add(page);
        page.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});page.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});page.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});page.RowDefinitions.Add(new RowDefinition{Height=new GridLength(1,GridUnitType.Star)});
        var header=new DockPanel{LastChildFill=true,Margin=new Thickness(0,0,0,20)};
        var install=SkillUi.AsyncButton("＋ 安装技能",Install,true);DockPanel.SetDock(install,Dock.Right);install.Margin=new Thickness(12,0,0,0);header.Children.Add(install);
        var analysis=SkillUi.Button("Agent 任务",()=>{if(drawerHost.Dismiss())Content=new AnalysisPage(supervisor,()=>Content=drawerHost);});DockPanel.SetDock(analysis,Dock.Right);header.Children.Add(analysis);
        var heading=new StackPanel();heading.Children.Add(SkillUi.Text("技能","H1"));header.Children.Add(heading);page.Children.Add(header);
        var tabs=new WrapPanel();libraryTab=SkillUi.AsyncButton("技能库",()=>SelectMain("library"));recordsTab=SkillUi.AsyncButton("调用记录",()=>SelectMain("records"));reportsTab=SkillUi.AsyncButton("微信报告",()=>SelectMain("reports"));tabs.Children.Add(libraryTab);tabs.Children.Add(recordsTab);tabs.Children.Add(reportsTab);tabs.Children.Add(SkillUi.AsyncButton("刷新",Refresh));Grid.SetRow(tabs,1);page.Children.Add(tabs);
        status.Margin=new Thickness(0,0,0,10);Grid.SetRow(status,2);page.Children.Add(status);
        var content=new Grid();Grid.SetRow(content,3);page.Children.Add(content);libraryScroll=SkillUi.Scroll(library);recordsScroll=SkillUi.Scroll(records);recordsScroll.Visibility=Visibility.Collapsed;content.Children.Add(libraryScroll);content.Children.Add(recordsScroll);
        reportsScroll=SkillUi.Scroll(reports);reportsScroll.Visibility=Visibility.Collapsed;content.Children.Add(reportsScroll);
        var toolbar=new WrapPanel{Margin=new Thickness(0,4,0,20)};
        var searchBox=new Grid{Width=280,Margin=new Thickness(0,0,10,10)};searchBox.Children.Add(search);
        var placeholder=SkillUi.Text("搜索技能名称或 ID");placeholder.IsHitTestVisible=false;placeholder.VerticalAlignment=VerticalAlignment.Center;placeholder.Margin=new Thickness(12,0,12,0);searchBox.Children.Add(placeholder);
        search.TextChanged+=(_,_)=>placeholder.Visibility=search.Text.Length==0?Visibility.Visible:Visibility.Collapsed;
        filter.Margin=new Thickness(0,0,14,10);toolbar.Children.Add(searchBox);toolbar.Children.Add(filter);
        library.Children.Add(toolbar);library.Children.Add(listHost);
        
        records.Children.Add(recordHost);more=SkillUi.AsyncButton("加载更多",()=>LoadRecords(false));records.Children.Add(more);more.Visibility=Visibility.Collapsed;
        search.TextChanged+=(_,_)=>QueueSearch();filter.SelectionChanged+=(_,_)=>QueueSearch();debounce.Tick+=async(_,_)=>{debounce.Stop();await LoadLibrary();};
        save=SkillUi.AsyncButton("保存配置",Save,true);run=SkillUi.AsyncButton("试运行（不发送微信）",Test,true);enable=SkillUi.AsyncButton("启用技能",Toggle);remove=SkillUi.AsyncButton("移除技能",Remove);
        remove.SetResourceReference(ForegroundProperty,"Bad");result.IsReadOnly=true;
        drawer=new WorkspaceDrawer();detailName=drawer.Heading;detailId=drawer.Subtitle;detailStatus=drawer.Status;drawer.Body.Content=detailBody;drawer.Busy=()=>detailBusy;drawer.DeactivateContent=DeactivateDetail;
        var detailTabBar=new WrapPanel{Margin=new Thickness(0,12,0,0)};
        foreach(var (id,label) in new[]{("overview","概览"),("config","配置"),("test","试运行")}){var button=SkillUi.Button(label,()=>ShowDetailTab(id));detailTabs[id]=button;detailTabBar.Children.Add(button);}drawer.HeaderExtra.Children.Add(detailTabBar);
        Loaded+=async(_,_)=>{loaded=true;await Refresh();};
        Unloaded+=(_,_)=>{loaded=false;listGeneration++;targetsGeneration++;targetsLoading=false;debounce.Stop();key.Clear();privateAccounts.Close();groupAccounts.Close();groupPicker.Close();};
        SetTabStyle();
    }
    void BuildGroupEditor()
    {
        SkillUi.Field(privateSelection,"允许私聊调用的微信账号",privateAccounts,"可多选本机账号；运行时按实际登录账号使用对应权限。");
        privateScope.Checked+=(_,_)=>privateSelection.Visibility=Visibility.Visible;privateScope.Unchecked+=(_,_)=>{privateAccounts.Close();privateSelection.Visibility=Visibility.Collapsed;};
        SkillUi.Check(groupEditor,groupScope);
        SkillUi.Field(allAccountSelection,"允许群聊调用的微信账号",groupAccounts,"所选账号的全部群聊均可调用此技能；运行时仍遵循现有回复范围和身份规则。");groupEditor.Children.Add(allAccountSelection);
        SkillUi.Check(groupEditor,restrictGroups);
        SkillUi.Field(groupSelection,"指定群聊",groupPicker,"可跨账号多选。每项标明微信账号和群名称，同名群仍按所属账号分别保存。");groupEditor.Children.Add(groupSelection);
        groupEditor.Children.Add(refreshGroups);targetStatus.Margin=new Thickness(0,4,0,12);groupEditor.Children.Add(targetStatus);groupEditor.Children.Add(resolveLegacy);
        groupScope.Checked+=OnScopeChanged;groupScope.Unchecked+=OnScopeChanged;restrictGroups.Checked+=OnScopeChanged;restrictGroups.Unchecked+=OnScopeChanged;
        UpdateScopeAvailability();
    }
    void OnScopeChanged(object sender,RoutedEventArgs args)
    {
        if(changing)return;
        if(sender is CheckBox box&&box.IsChecked==true){changing=true;if(ReferenceEquals(box,groupScope))restrictGroups.IsChecked=false;else groupScope.IsChecked=false;changing=false;}
        groupModeEdited=true;legacyGroupMode=false;UpdateScopeAvailability();
    }
    static string GroupKey(string accountId,string groupId)=>JsonSerializer.Serialize(new[]{accountId,groupId});
    static SkillGroupTarget DecodeGroupKey(string key){var pair=JsonSerializer.Deserialize<string[]>(key)!;return new(){AccountId=pair[0],GroupId=pair[1]};}
    async Task LoadTargets()
    {
        if(selected==null)return;
        var skillId=selected.Id;int generation=++targetsGeneration;targetsLoading=true;groupPicker.Close();UpdateScopeAvailability();targetStatus.Text="正在读取本机账号和群聊目录…";
        try
        {
            var response=await client.Targets(skillId);
            if(generation!=targetsGeneration||selected?.Id!=skillId)return;ApplyTargets(response);
        }
        catch(Exception ex){if(generation==targetsGeneration){targetStatus.Text=SkillUi.Error(ex)+" 已选范围仍会保留。";}}
        finally{if(generation==targetsGeneration){targetsLoading=false;UpdateScopeAvailability();}}
    }
    void ApplyTargets(SkillTargets response)
    {
        targets=response;changing=true;
        var accounts=response.Accounts.Select(x=>new ContactInfo{Wxid=x.Id,Name=x.ToString()}).ToArray();
        privateAccounts.SetDirectory(accounts,privateAccounts.SelectedIds,true,response.Accounts.Length==0?"暂无本机微信账号目录。":"");
        groupAccounts.SetDirectory(accounts,groupAccounts.SelectedIds,true,response.Accounts.Length==0?"暂无本机微信账号目录。":"");
        var groups=response.AllGroups.Select(x=>new ContactInfo{Wxid=GroupKey(x.AccountId,x.Id),Name=(x.AccountName.Length>0?x.AccountName:x.AccountId)+" · "+(x.Label.Length>0?x.Label:x.Name)+"（"+x.AccountId+"）",Remark=x.Remark,IsGroup=true});
        groupPicker.SetDirectory(groups,groupPicker.SelectedIds,true,response.AllGroups.Length==0?"暂无已缓存群聊。已保存的选择会保留。":"");
        targetStatus.Text=string.Join("\n",response.DirectoryStatuses.Where(x=>!x.Available).Select(x=>x.AccountId+"："+(x.Message.Length>0?x.Message:"群目录暂不可用")));
        if(legacyGroupMode)targetStatus.Text="原群聊配置同时包含全部群和指定群。请选择一种新模式后保存；不选择时仅保存私聊等设置，原群聊权限保持。\n"+LegacySummary();
        if(response.LegacyPrivateNeedsAccountBinding&&privateAccounts.SelectedIds.Length==0)targetStatus.Text+="\n原私聊范围尚未选择账号，请在上方多选账号后保存。";
        changing=false;UpdateScopeAvailability();
    }
    string LegacySummary()=>selected==null?"":string.Join("；",selected.Scope.AccountGroups.Where(x=>x.Value.Enabled).Select(x=>x.Key+" · "+(x.Value.RestrictToSelected?$"指定 {x.Value.GroupIds.Length} 个群":"全部群")));
    void UpdateScopeAvailability()
    {
        groupScope.IsEnabled=!targetsLoading&&restrictGroups.IsChecked!=true;
        restrictGroups.IsEnabled=!targetsLoading&&groupScope.IsChecked!=true;
        allAccountSelection.Visibility=groupScope.IsChecked==true?Visibility.Visible:Visibility.Collapsed;
        groupSelection.Visibility=restrictGroups.IsChecked==true?Visibility.Visible:Visibility.Collapsed;
        refreshGroups.Visibility=restrictGroups.IsChecked==true?Visibility.Visible:Visibility.Collapsed;refreshGroups.IsEnabled=!targetsLoading;
        groupAccounts.IsEnabled=!targetsLoading;groupPicker.IsEnabled=!targetsLoading;
        resolveLegacy.Visibility=legacyGroupMode?Visibility.Visible:Visibility.Collapsed;
        if(groupScope.IsChecked!=true)groupAccounts.Close();if(restrictGroups.IsChecked!=true)groupPicker.Close();
    }
    static string ScopeLabel(SkillScope scope)
    {
        var labels=new List<string>();if(scope.Private)labels.Add($"私聊 · {scope.PrivateAccountIds.Length} 个账号");
        if(scope.GroupMode=="all")labels.Add($"全部群聊 · {scope.GroupAccountIds.Length} 个账号");else if(scope.GroupMode=="selected")labels.Add($"指定群聊 · {scope.GroupTargets.Length} 个群");else if(scope.GroupMode=="legacy")labels.Add("旧群聊范围待选择模式");
        return labels.Count>0?string.Join(" · ",labels):"未授权";
    }
    void QueueSearch(){if(!loaded)return;debounce.Stop();debounce.Start();}
    void SetTabStyle(){libraryTab.SetResourceReference(StyleProperty,mainTab=="library"?"Primary":"Ghost");recordsTab.SetResourceReference(StyleProperty,mainTab=="records"?"Primary":"Ghost");reportsTab.SetResourceReference(StyleProperty,mainTab=="reports"?"Primary":"Ghost");}
    async Task SelectMain(string name)
    {mainTab=name;libraryScroll.Visibility=name=="library"?Visibility.Visible:Visibility.Collapsed;recordsScroll.Visibility=name=="records"?Visibility.Visible:Visibility.Collapsed;reportsScroll.Visibility=name=="reports"?Visibility.Visible:Visibility.Collapsed;SetTabStyle();await Refresh();}
    async Task Refresh(){if(mainTab=="library")await LoadLibrary();else if(mainTab=="records")await LoadRecords(true);else await LoadReports();}
    async Task LoadReports()
    {
        int generation=++reportsGeneration;
        status.Text="正在读取微信报告…";
        try
        {
            var items=await client.Reports();
            if(!loaded||mainTab!="reports"||generation!=reportsGeneration)return;
            reports.Children.Clear();
            foreach(var item in items)
            {
                var card=new StackPanel();
                string execution=item.Status switch {
                    "running"=>"正在查询","generated"=>"报告已生成","needs_input"=>"等待补充信息",
                    "interrupted"=>"查询已中断","failed"=>"查询失败",_=>"查询状态未知"
                };
                card.Children.Add(SkillUi.Text(execution,"H2"));
                SkillUi.Gap(card);
                if(item.Status=="generated")card.Children.Add(SkillUi.Text(ReportDelivery(item)));
                card.Children.Add(SkillUi.Text(DateTimeOffset.FromUnixTimeMilliseconds(item.UpdatedAt).ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss")+" · 任务 "+item.TaskId));
                if(item.TaskId!=item.RunId)card.Children.Add(SkillUi.Text("运行 "+item.RunId));
                reports.Children.Add(SkillUi.Card(card));
            }
            status.Text=items.Length==0?"近 7 天暂无微信报告记录。":"近 7 天";
        }
        catch(Exception e){if(loaded&&mainTab=="reports"&&generation==reportsGeneration)SkillUi.Error(status,e);}
    }
    static string ReportDelivery(WechatReport item)
    {
        string state=item.DeliveryStatus switch {
            "send_requested" or "locally_persisted"=>"微信待发送","bridge_accepted"=>"微信桥接已接收",
            "sent_unconfirmed" when item.DeliveryReason=="sent"=>"桥接已执行，微信送达未确认",
            "sent_unconfirmed"=>"微信发送结果未知","delivery_confirmed"=>"微信送达已确认",
            "send_failed"=>"微信发送失败","send_cancelled"=>"微信发送已取消","send_expired"=>"微信发送已超时",
            _=>"微信发送状态未知"
        };
        string reason=item.DeliveryReason switch {
            "draft_preexisting"=>"输入框已有草稿","draft_unreadable"=>"无法读取输入框正文",
            "draft_changed"=>"输入框内容已变化","draft_cleanup_failed"=>"无法确认输入框已清理",
            "chat_mismatch"=>"当前会话与收件人不符","draft_text_mismatch"=>"输入框正文校验失败",
            "send_button_missing"=>"未找到发送按钮","click_uncertain"=>"无法确认发送按钮是否生效",
            "residue_left"=>"发送后输入框仍有正文","rate_limited"=>"微信限制了本次发送",
            "input_dirty"=>"输入框存在草稿或正文校验失败","confirmation_timeout"=>"等待回执超时",
            _=>item.DeliveryStatus=="send_failed"?item.DeliveryReason:""
        };
        return string.IsNullOrEmpty(reason)?state:state+" · "+reason;
    }
    async Task LoadLibrary()
    {
        int generation=++listGeneration;status.Text="正在读取技能库…";
        try
        {
            var items=await client.List(search.Text.Trim(),new[]{"all","enabled","disabled","needs_config"}[Math.Max(0,filter.SelectedIndex)]);
            if(generation!=listGeneration)return;listHost.Children.Clear();libraryTab.Content="技能库  "+items.Length;status.Text="";
            if(items.Length==0)
            {
                var empty=new StackPanel{Margin=new Thickness(0,35,0,35)};empty.Children.Add(SkillUi.Text("没有匹配的技能","H2"));SkillUi.Gap(empty);empty.Children.Add(SkillUi.Button("清除筛选",()=>{search.Clear();filter.SelectedIndex=0;QueueSearch();}));listHost.Children.Add(SkillUi.Card(empty));
            }
            foreach(var item in items)listHost.Children.Add(SkillCard(item));
        }
        catch(Exception ex){if(generation==listGeneration){SkillUi.Error(status,ex);status.Text+=" 当前列表可能不是最新状态。";}}
    }
    Border SkillCard(SkillSummary skill)
    {
        var card=new StackPanel();var top=new DockPanel();var state=SkillUi.Text(SkillUi.State(skill));state.SetResourceReference(TextBlock.ForegroundProperty,skill.Enabled?"Ok":"Muted");DockPanel.SetDock(state,Dock.Right);top.Children.Add(state);top.Children.Add(SkillUi.Text(skill.Name,"H2"));card.Children.Add(top);
        var identity=SkillUi.Text(skill.Provider+" · "+skill.Id+" · "+(skill.Version??"版本未声明"));identity.Margin=new Thickness(0,8,0,0);card.Children.Add(identity);
        var desc=SkillUi.Text(skill.Description);desc.Margin=new Thickness(0,14,0,16);card.Children.Add(desc);
        var metadata=new WrapPanel();Meta("使用场景",ScopeLabel(skill.Scope));Meta("调用方式","收到消息后按需调用");Meta("凭据状态",skill.CredentialConfigured?"已配置":"待配置");Meta("最近调用",skill.LastRun==null?"暂无记录":SkillUi.Time(skill.LastRun.StartedAt)+" · "+SkillUi.RunState(skill.LastRun.Status));card.Children.Add(metadata);
        var footer=new WrapPanel{Margin=new Thickness(0,16,0,0)};footer.Children.Add(SkillUi.AsyncButton("查看详情",()=>OpenDetail(skill.Id,"overview")));if(!skill.BuiltIn){footer.Children.Add(SkillUi.AsyncButton("配置",()=>OpenDetail(skill.Id,"config")));footer.Children.Add(SkillUi.AsyncButton("试运行",()=>OpenDetail(skill.Id,"test")));}card.Children.Add(footer);
        return SkillUi.Card(card);
        void Meta(string caption,string value){var box=new StackPanel{MinWidth=170,Margin=new Thickness(0,0,24,12)};box.Children.Add(SkillUi.Text(caption));var val=SkillUi.Text(value.Length==0?"未授权":value);val.SetResourceReference(TextBlock.ForegroundProperty,"Text");val.Margin=new Thickness(0,7,0,0);box.Children.Add(val);metadata.Children.Add(box);}
    }
    Task Install()
    {
        if(!drawerHost.CanClose)return Task.CompletedTask;var view=new InstallSkillWindow(client);
        view.ConfigureRequested+=async id=>{if(!ReferenceEquals(drawerHost.View,view))return;drawerHost.Hide(view.Frame);view.Deactivate();await LoadLibrary();await OpenDetail(id,"config");};
        drawerHost.Show(view,view.Frame);return Task.CompletedTask;
    }
    async Task OpenDetail(string id,string tab)
    {
        if(detailBusy||!drawerHost.CanClose)return;int generation=++detailGeneration;key.Clear();selected=null;detailName.Text="正在读取技能…";detailId.Text=id;detailBody.Children.Clear();drawerHost.Show(drawer,drawer);detailStatus.Text="";
        try{var skill=await client.Detail(id);if(generation!=detailGeneration)return;selected=skill;Populate();await LoadTargets();if(generation!=detailGeneration)return;ShowDetailTab(tab);}
        catch(Exception ex){if(generation==detailGeneration)SkillUi.Error(detailStatus,ex);}
    }
    void CloseDetail()=>drawer.RequestClose();
    void DeactivateDetail(){++detailGeneration;++targetsGeneration;targetsLoading=false;key.Clear();privateAccounts.Close();groupAccounts.Close();groupPicker.Close();}
    void Populate()
    {
        if(selected==null)return;changing=true;detailName.Text=selected.Name;detailId.Text=selected.Id;
        if(scopeSkillId!=selected.Id){scopeSkillId=selected.Id;targets=null;}
        legacyGroupMode=selected.Scope.GroupMode=="legacy";groupModeEdited=false;groupScope.IsChecked=selected.Scope.GroupMode=="all";restrictGroups.IsChecked=selected.Scope.GroupMode=="selected";
        groupAccounts.SetDirectory(Enumerable.Empty<ContactInfo>(),selected.Scope.GroupAccountIds,true,"");groupPicker.SetDirectory(Enumerable.Empty<ContactInfo>(),selected.Scope.GroupTargets.Select(x=>GroupKey(x.AccountId,x.GroupId)),true,"");
        privateScope.IsChecked=selected.Scope.Private;privateAccounts.SetDirectory(targets?.Accounts.Select(x=>new ContactInfo{Wxid=x.Id,Name=x.ToString()})??Enumerable.Empty<ContactInfo>(),selected.Scope.PrivateAccountIds,true,"");privateSelection.Visibility=selected.Scope.Private?Visibility.Visible:Visibility.Collapsed;ownerOnly.IsChecked=selected.OwnerOnly;key.Clear();key.SetContext(selected.Id,selected.CredentialConfigured);changing=false;
        enable.Content=selected.Enabled?"停用技能":"启用技能";
    }
    void ShowDetailTab(string tab)
    {
        if(detailBusy||selected==null)return;privateAccounts.Close();groupAccounts.Close();groupPicker.Close();selectedTab=tab;detailBody.Children.Clear();
        foreach(var entry in detailTabs)entry.Value.SetResourceReference(StyleProperty,entry.Key==tab?"Primary":"Ghost");
        if(tab=="overview")
        {
            detailBody.Children.Add(SkillUi.Text(selected.Description));SkillUi.Gap(detailBody,18);
            detailBody.Children.Add(SkillUi.Text("来源　"+selected.Provider));SkillUi.Gap(detailBody);detailBody.Children.Add(SkillUi.Text("版本　"+(selected.Version??"来源未声明")));SkillUi.Gap(detailBody);detailBody.Children.Add(SkillUi.Text("安装状态　"+SkillUi.State(selected)));SkillUi.Gap(detailBody);
            detailBody.Children.Add(SkillUi.Text("依赖工具　"+string.Join("、",selected.Requirements)));SkillUi.Gap(detailBody);
            detailBody.Children.Add(SkillUi.Text("技能说明","H2"));SkillUi.Gap(detailBody);
            var markdown=SkillUi.Multiline(selected.Instructions.Length>0?selected.Instructions:"来源未提供技能说明。",260);markdown.IsReadOnly=true;detailBody.Children.Add(markdown);SkillUi.Gap(detailBody);
            if(selected.Tools.ValueKind==JsonValueKind.Array){detailBody.Children.Add(SkillUi.Text("工具权限"));var tools=SkillUi.Multiline(selected.Tools.GetRawText(),100);tools.IsReadOnly=true;SkillUi.Gap(detailBody,8);detailBody.Children.Add(tools);SkillUi.Gap(detailBody);}
            var actions=new WrapPanel();Attach(actions,enable);Attach(actions,remove);detailBody.Children.Add(actions);drawer.SetActions();
        }
        else if(tab=="config")
        {
            detailBody.Children.Add(SkillUi.Text("服务凭据","H2"));SkillUi.Gap(detailBody);SkillUi.Field(detailBody,"API Key",key,selected.CredentialConfigured?"已配置；留空保留。":"未配置");
            detailBody.Children.Add(SkillUi.Text("调用范围","H2"));SkillUi.Gap(detailBody,16);AttachCheck(privateScope);Attach(detailBody,privateSelection);Attach(detailBody,groupEditor);
            AttachCheck(ownerOnly);
            drawer.SetActions(save);
        }
        else
        {
            detailBody.Children.Add(SkillUi.Text("模拟一条消息","H2"));SkillUi.Gap(detailBody,16);SkillUi.Field(detailBody,"测试问题",question);
            drawer.SetActions(run);run.IsEnabled=selected.Configured;if(!selected.Configured)detailBody.Children.Add(SkillUi.Text("请先保存有效凭据及调用配置，再试运行。"));SkillUi.Gap(detailBody,16);SkillUi.Field(detailBody,"执行结果",result,"这是技能执行结果，不表示微信已送达。");
        }
        void AttachCheck(CheckBox check){Detach(check);SkillUi.Check(detailBody,check);}
    }
    static void Detach(FrameworkElement element){if(element.Parent is Panel p)p.Children.Remove(element);else if(element.Parent is Decorator d)d.Child=null;}
    static void Attach(Panel panel,FrameworkElement element){Detach(element);panel.Children.Add(element);}
    async Task WithDetail(Func<Task> operation)
    {
        if(detailBusy||selected==null)return;detailBusy=true;detailBody.IsEnabled=false;detailStatus.Text="正在处理…";
        try{await operation();}
        catch(Exception ex){SkillUi.Error(detailStatus,ex);}
        finally{detailBusy=false;detailBody.IsEnabled=true;}
    }
    async Task Save()
    {
        if(changing||selected==null)return;
        if(targetsLoading){detailStatus.Text="正在读取所选账号的群聊，请稍候再保存。";return;}
        string mode=groupScope.IsChecked==true?"all":restrictGroups.IsChecked==true?"selected":"off";
        bool saveGroups=!legacyGroupMode||groupModeEdited;
        if(saveGroups&&mode=="all"&&groupAccounts.SelectedIds.Length==0){detailStatus.Text="请选择至少一个允许群聊调用的微信账号。";return;}
        if(saveGroups&&mode=="selected"&&groupPicker.SelectedIds.Length==0){detailStatus.Text="请选择至少一个指定群聊。";return;}
        if(privateScope.IsChecked==true&&privateAccounts.SelectedIds.Length==0){detailStatus.Text="请选择至少一个允许私聊调用的微信账号。";return;}
        await WithDetail(async()=>
        {
            var scope=new Dictionary<string,object>{{"private",privateScope.IsChecked==true},{"privateAccountIds",privateAccounts.SelectedIds}};
            if(saveGroups){scope["groupMode"]=mode;scope["groupAccountIds"]=mode=="all"?groupAccounts.SelectedIds:Array.Empty<string>();scope["groupTargets"]=mode=="selected"?groupPicker.SelectedIds.Select(DecodeGroupKey).Select(x=>new{accountId=x.AccountId,groupId=x.GroupId}).ToArray():Array.Empty<object>();}
            var patch=new Dictionary<string,object>{{"scope",scope},{"ownerOnly",ownerOnly.IsChecked==true}};
            if(!string.IsNullOrWhiteSpace(key.Password))patch["apiKey"]=key.Password.Trim();
            var id=selected!.Id;await client.Configure(id,selected.Revision,patch);key.Clear();selected=await client.Detail(id);
            Populate();await LoadTargets();
            detailStatus.Text=saveGroups?"配置已保存。":"其他配置已保存；原群聊范围保持，尚未选择新群聊模式。";SaveFeedback.Saved();await LoadLibrary();
        });
    }
    async Task Toggle()
    {
        await WithDetail(async()=>{var id=selected!.Id;await client.Configure(id,selected.Revision,new {enabled=!selected.Enabled});selected=await client.Detail(id);Populate();detailStatus.Text=selected.Enabled?"技能已启用。":"技能已停用。";SaveFeedback.Saved();await LoadLibrary();});
        if(selected!=null)ShowDetailTab(selectedTab);
    }
    async Task Remove()
    {
        if(selected==null)return;
        if(MessageBox.Show(Window.GetWindow(this),"移除后将停止使用此技能。历史调用记录和用户独立文件会保留。确定移除？","移除技能",MessageBoxButton.OKCancel,MessageBoxImage.Question)!=MessageBoxResult.OK)return;
        await WithDetail(async()=>{await client.Remove(selected!.Id,selected.Revision);key.Clear();drawerHost.Hide(drawer);selected=null;await LoadLibrary();status.Text="技能已移除。";});
    }
    async Task Test()
    {
        if(string.IsNullOrWhiteSpace(question.Text)){detailStatus.Text="请输入测试问题。";return;}
        await WithDetail(async()=>{result.Clear();detailStatus.Text="正在读取技能说明并执行，请稍候…";var runResult=await client.Test(selected!.Id,question.Text.Trim());result.Text=runResult.Text;detailStatus.Text=SkillUi.RunState(runResult.Status)+" · "+SkillUi.Time(runResult.StartedAt)+" · 未发送微信";await LoadLibrary();});
    }
    async Task LoadRecords(bool reset)
    {
        if(recordsBusy)return;recordsBusy=true;more.IsEnabled=false;int generation=++recordsGeneration;status.Text="正在读取调用记录…";
        try
        {
            var page=await client.Runs(before:reset?null:cursor);if(generation!=recordsGeneration)return;if(reset)recordHost.Children.Clear();
            foreach(var item in page.Items)
            {
                var box=new StackPanel();box.Children.Add(SkillUi.Text(SkillUi.RunState(item.Status)+" · "+item.SkillId,"H2"));SkillUi.Gap(box);
                box.Children.Add(SkillUi.Text(SkillUi.Time(item.StartedAt)+" · "+((item.Origin=="desktop-test"||item.Trigger=="desktop-test")?"本机试运行":"收到消息")+" · "+item.RunId));
                if(!string.IsNullOrEmpty(item.ErrorCode)){SkillUi.Gap(box);box.Children.Add(SkillUi.Text("失败原因："+(item.ErrorMessage??item.ErrorCode)));}
                if(item.Text.Length>0){SkillUi.Gap(box);box.Children.Add(SkillUi.Text(item.Text));}
                if(item.Error.ValueKind is JsonValueKind.String or JsonValueKind.Object){SkillUi.Gap(box);box.Children.Add(SkillUi.Text(item.Error.ToString()));}
                if(DateTimeOffset.TryParse(item.StartedAt,out var started)&&DateTimeOffset.TryParse(item.FinishedAt,out var finished)){SkillUi.Gap(box);box.Children.Add(SkillUi.Text("耗时 "+(finished-started).TotalSeconds.ToString("0.0")+" 秒"));}
                recordHost.Children.Add(SkillUi.Card(box));
            }
            if(reset&&page.Items.Length==0){var empty=new StackPanel{Margin=new Thickness(0,40,0,40)};empty.Children.Add(SkillUi.Text("还没有调用记录","H2"));recordHost.Children.Add(SkillUi.Card(empty));}
            cursor=page.NextCursor;more.Visibility=string.IsNullOrEmpty(cursor)?Visibility.Collapsed:Visibility.Visible;status.Text="";
        }
        catch(Exception ex){SkillUi.Error(status,ex);}
        finally{recordsBusy=false;more.IsEnabled=true;}
    }
}
