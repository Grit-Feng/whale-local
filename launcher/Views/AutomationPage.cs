using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;

namespace WhaleLauncher.Views;

// Preserves the existing reminder/diary page and its refresh contract unchanged.
public sealed class AutomationPage : UserControl, IRefreshable
{
    readonly RuntimeSupervisor supervisor;
    readonly ContentControl host=new();
    readonly DrawerHost drawerHost=new();
    readonly Button remindersButton,schedulesButton,conditionsButton;
    readonly ReminderPage reminders;
    SkillSchedulesPage schedules;
    SkillConditionsPage conditions;
    public AutomationPage(RuntimeSupervisor supervisor)
    {
        this.supervisor=supervisor;reminders=new ReminderPage(supervisor);
        var root=new DockPanel();Content=drawerHost;drawerHost.Workspace.Content=root;
        var tabs=new WrapPanel{Margin=new Thickness(24,18,24,0)};DockPanel.SetDock(tabs,Dock.Top);root.Children.Add(tabs);
        remindersButton=SkillUi.Button("主动与提醒",()=>Select(false),true);schedulesButton=SkillUi.Button("Skill 定时任务",()=>Select(true));conditionsButton=SkillUi.Button("条件推送",SelectConditions);tabs.Children.Add(remindersButton);tabs.Children.Add(schedulesButton);tabs.Children.Add(conditionsButton);root.Children.Add(host);Select(false);
    }
    void Select(bool schedule)
    {
        if(!drawerHost.CanClose)return;drawerHost.Dismiss();
        host.Content=schedule?(schedules??=new SkillSchedulesPage(supervisor,drawerHost)):reminders;
        conditionsButton.SetResourceReference(StyleProperty,"Ghost");
        remindersButton.SetResourceReference(StyleProperty,schedule?"Ghost":"Primary");schedulesButton.SetResourceReference(StyleProperty,schedule?"Primary":"Ghost");
    }
    void SelectConditions()
    {
        if(!drawerHost.CanClose)return;drawerHost.Dismiss();host.Content=conditions??=new SkillConditionsPage(supervisor,drawerHost);
        conditionsButton.SetResourceReference(StyleProperty,"Primary");remindersButton.SetResourceReference(StyleProperty,"Ghost");schedulesButton.SetResourceReference(StyleProperty,"Ghost");
    }
    public Task RefreshAsync()=>host.Content is IRefreshable refresh?refresh.RefreshAsync():Task.CompletedTask;
}
