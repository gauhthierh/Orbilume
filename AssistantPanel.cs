using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

// Bouton de la barre d'outils native, sans coordonnées d'écran fixes.
internal static class AssistantPanel
{
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);

    private static bool IsToolbarButton(AutomationElement button, AutomationElement window)
    {
        var parent = TreeWalker.ControlViewWalker.GetParent(button);
        for (int depth = 0; parent != null && depth < 12; depth++)
        {
            if (parent.Current.ControlType == ControlType.ToolBar) return true;
            if (parent.Equals(window)) break;
            parent = TreeWalker.ControlViewWalker.GetParent(parent);
        }
        return false;
    }

    private static bool PanelVisible(AutomationElement window)
    {
        var documents = window.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
            new PropertyCondition(AutomationElement.NameProperty, "Perplexity")));
        foreach (AutomationElement document in documents)
        {
            var bounds = document.Current.BoundingRectangle;
            if (!document.Current.IsOffscreen && bounds.Width > 50 && bounds.Height > 50) return true;
        }
        return false;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 0) throw new Exception("Titre de la page Comet requis.");
            var candidates = new List<AutomationElement>();
            var windows = AutomationElement.RootElement.FindAll(TreeScope.Children,
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Window));
            foreach (AutomationElement window in windows)
            {
                try
                {
                    var process = Process.GetProcessById(window.Current.ProcessId);
                    if (process.ProcessName.Equals("comet", StringComparison.OrdinalIgnoreCase) &&
                        window.Current.Name.StartsWith(args[0], StringComparison.Ordinal)) candidates.Add(window);
                }
                catch (ElementNotAvailableException) { }
                catch (ArgumentException) { }
            }
            if (candidates.Count != 1) throw new Exception("Fenetre Comet absente ou ambigue : " + candidates.Count);
            var target = candidates[0];
            var buttons = target.FindAll(TreeScope.Descendants, new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                new PropertyCondition(AutomationElement.NameProperty, "Assistant")));
            var matches = new List<AutomationElement>();
            foreach (AutomationElement button in buttons)
                if (!button.Current.IsOffscreen && IsToolbarButton(button, target)) matches.Add(button);
            if (matches.Count != 1) throw new Exception("Bouton Assistant de la barre d'outils introuvable ou ambigu.");
            if (args.Length > 1 && args[1] == "--inspect")
            {
                Console.WriteLine("{\"buttonFound\":true,\"documentPresent\":" + (PanelVisible(target) ? "true" : "false") + "}");
                return 0;
            }
            var handle = new IntPtr(target.Current.NativeWindowHandle);
            if (IsIconic(handle)) ShowWindow(handle, 9);
            SetForegroundWindow(handle);
            object pattern;
            if (!matches[0].TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
                throw new Exception("Le bouton Assistant ne propose pas l'action Invoke.");
            ((InvokePattern)pattern).Invoke();
            Console.WriteLine("{\"clicked\":true}");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
