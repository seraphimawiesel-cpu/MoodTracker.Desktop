using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Text.Json;

namespace MoodTracker.Desktop;

public sealed class MainForm : Form
{
    private const string AppHost = "mood-tracker.local";
    private readonly WebView2 webView;
    private readonly MoodDatabase database;

    public MainForm()
    {
        Text = "Трекер настроения БАР II";
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(960, 680);
        Size = new Size(1240, 860);

        webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(238, 247, 241)
        };
        database = new MoodDatabase(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "BipolarMoodTracker",
            "mood-tracker.db"));

        Controls.Add(webView);
        Load += OnLoad;
    }

    private async void OnLoad(object? sender, EventArgs e)
    {
        try
        {
            await InitializeWebViewAsync();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"Не удалось открыть приложение.\n\n{ex.Message}",
                "Трекер настроения",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
    }

    private async Task InitializeWebViewAsync()
    {
        string userDataFolder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "BipolarMoodTracker",
            "WebView2");
        Directory.CreateDirectory(userDataFolder);

        CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(
            browserExecutableFolder: null,
            userDataFolder: userDataFolder);

        await webView.EnsureCoreWebView2Async(environment);
        webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;

        string webRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
        if (!Directory.Exists(webRoot))
        {
            throw new DirectoryNotFoundException($"Не найдена папка интерфейса: {webRoot}");
        }

        webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
            AppHost,
            webRoot,
            CoreWebView2HostResourceAccessKind.Allow);

        webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
        webView.CoreWebView2.Settings.AreDevToolsEnabled = false;
        webView.Source = new Uri($"https://{AppHost}/index.html");
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string? requestId = null;

        try
        {
            using JsonDocument document = JsonDocument.Parse(e.WebMessageAsJson);
            JsonElement root = document.RootElement;
            if (!root.TryGetProperty("source", out JsonElement source)
                || source.GetString() != "mood-tracker")
            {
                return;
            }

            requestId = root.GetProperty("requestId").GetString();
            string action = root.GetProperty("action").GetString()
                ?? throw new InvalidOperationException("Storage action is required.");
            JsonElement payload = root.TryGetProperty("payload", out JsonElement payloadElement)
                ? payloadElement
                : default;

            object? result = database.Handle(action, payload);
            SendStorageResponse(requestId, ok: true, result, error: null);
        }
        catch (Exception ex)
        {
            SendStorageResponse(requestId, ok: false, result: null, error: ex.Message);
        }
    }

    private void SendStorageResponse(string? requestId, bool ok, object? result, string? error)
    {
        if (string.IsNullOrWhiteSpace(requestId) || webView.CoreWebView2 is null)
        {
            return;
        }

        Dictionary<string, object?> message = new()
        {
            ["source"] = "mood-tracker-sql",
            ["requestId"] = requestId,
            ["ok"] = ok,
            ["result"] = result,
            ["error"] = error
        };

        webView.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(message));
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            webView.Dispose();
        }

        base.Dispose(disposing);
    }
}
