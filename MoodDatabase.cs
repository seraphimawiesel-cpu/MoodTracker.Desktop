using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace MoodTracker.Desktop;

public sealed class MoodDatabase
{
    private readonly string connectionString;

    public MoodDatabase(string databasePath)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(databasePath)!);
        connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = databasePath
        }.ToString();

        Initialize();
    }

    public object? Handle(string action, JsonElement payload)
    {
        return action switch
        {
            "ping" => new { kind = "sqlite" },
            "getSetting" => GetSetting(payload.GetProperty("key").GetString()!),
            "putSetting" => PutSetting(payload.GetProperty("key").GetString()!, payload.GetProperty("value")),
            "getEntry" => GetEntry(payload.GetProperty("date").GetString()!),
            "getAllEntries" => GetAllEntries(),
            "putEntry" => PutEntry(payload.GetProperty("entry")),
            "deleteEntry" => DeleteEntry(payload.GetProperty("date").GetString()!),
            _ => throw new InvalidOperationException($"Unknown storage action: {action}")
        };
    }

    private void Initialize()
    {
        using SqliteConnection connection = OpenConnection();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = """
            CREATE TABLE IF NOT EXISTS entries (
                date TEXT PRIMARY KEY NOT NULL,
                data TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """;
        command.ExecuteNonQuery();
    }

    private JsonNode? GetSetting(string key)
    {
        using SqliteConnection connection = OpenConnection();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT value FROM settings WHERE key = $key";
        command.Parameters.AddWithValue("$key", key);
        object? value = command.ExecuteScalar();
        return value is string json ? JsonNode.Parse(json) : null;
    }

    private object? PutSetting(string key, JsonElement value)
    {
        using SqliteConnection connection = OpenConnection();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = """
            INSERT INTO settings (key, value, updated_at)
            VALUES ($key, $value, $updatedAt)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            """;
        command.Parameters.AddWithValue("$key", key);
        command.Parameters.AddWithValue("$value", value.GetRawText());
        command.Parameters.AddWithValue("$updatedAt", DateTimeOffset.UtcNow.ToString("O"));
        command.ExecuteNonQuery();
        return null;
    }

    private JsonNode? GetEntry(string date)
    {
        using SqliteConnection connection = OpenConnection();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT data FROM entries WHERE date = $date";
        command.Parameters.AddWithValue("$date", date);
        object? value = command.ExecuteScalar();
        return value is string json ? JsonNode.Parse(json) : null;
    }

    private JsonArray GetAllEntries()
    {
        JsonArray entries = [];
        using SqliteConnection connection = OpenConnection();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "SELECT data FROM entries ORDER BY date DESC";
        using SqliteDataReader reader = command.ExecuteReader();
        while (reader.Read())
        {
            JsonNode? node = JsonNode.Parse(reader.GetString(0));
            if (node is not null)
            {
                entries.Add(node);
            }
        }

        return entries;
    }

    private object? PutEntry(JsonElement entry)
    {
        string date = entry.GetProperty("date").GetString()
            ?? throw new InvalidOperationException("Entry date is required.");
        string createdAt = entry.TryGetProperty("createdAt", out JsonElement createdAtElement)
            ? createdAtElement.GetString() ?? DateTimeOffset.UtcNow.ToString("O")
            : DateTimeOffset.UtcNow.ToString("O");
        string updatedAt = entry.TryGetProperty("updatedAt", out JsonElement updatedAtElement)
            ? updatedAtElement.GetString() ?? DateTimeOffset.UtcNow.ToString("O")
            : DateTimeOffset.UtcNow.ToString("O");

        using SqliteConnection connection = OpenConnection();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = """
            INSERT INTO entries (date, data, created_at, updated_at)
            VALUES ($date, $data, $createdAt, $updatedAt)
            ON CONFLICT(date) DO UPDATE SET
                data = excluded.data,
                updated_at = excluded.updated_at
            """;
        command.Parameters.AddWithValue("$date", date);
        command.Parameters.AddWithValue("$data", entry.GetRawText());
        command.Parameters.AddWithValue("$createdAt", createdAt);
        command.Parameters.AddWithValue("$updatedAt", updatedAt);
        command.ExecuteNonQuery();
        return null;
    }

    private object? DeleteEntry(string date)
    {
        using SqliteConnection connection = OpenConnection();
        using SqliteCommand command = connection.CreateCommand();
        command.CommandText = "DELETE FROM entries WHERE date = $date";
        command.Parameters.AddWithValue("$date", date);
        command.ExecuteNonQuery();
        return null;
    }

    private SqliteConnection OpenConnection()
    {
        SqliteConnection connection = new(connectionString);
        connection.Open();
        return connection;
    }
}
