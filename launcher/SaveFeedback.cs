#nullable enable annotations
using System;
namespace WhaleLauncher;
/// <summary>Publish only after persistence succeeds. Messages must be fixed UI text, never form values.</summary>
public static class SaveFeedback
{
 public static event Action<string>? Succeeded;
 public static event Action? Failure;
 static SaveFeedback(){Api.RequestFailed+=Failed;}
 public static void Failed()=>Failure?.Invoke();
 public static void Saved(string message="保存成功")=>Succeeded?.Invoke(message);
}
