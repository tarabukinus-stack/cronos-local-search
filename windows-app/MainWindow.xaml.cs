using System.Collections.ObjectModel;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Input;
using Microsoft.Data.Sqlite;
using Microsoft.Win32;
using Microsoft.VisualBasic.FileIO;
using ExcelDataReader;

namespace CronosLocalSearch;

public partial class MainWindow : Window
{
    private const string ExportDirectory = @"X:\КРОНОС\Идентиф. номера граждан Украины 2003\exports";
    public ObservableCollection<SourceOption> Sources { get; } = new();
    public ObservableCollection<SearchResult> Results { get; } = new();

    public MainWindow()
    {
        InitializeComponent();
        DataContext = this;
        Loaded += async (_, _) => await RefreshSourcesAsync();
    }

    private async Task RefreshSourcesAsync()
    {
        try
        {
            if (!Directory.Exists(@"X:\"))
            {
                DriveStatus.Text = "Диск X: отключён";
                DriveBadge.Background = System.Windows.Media.Brushes.MistyRose;
                FooterStatus.Text = "Подключите внешний диск X: и нажмите «Обновить список».";
                Sources.Clear();
                return;
            }

            Directory.CreateDirectory(ExportDirectory);
            var paths = await Task.Run(() => ExportIndexer.ListDataFiles(ExportDirectory));
            Sources.Clear();
            foreach (var path in paths)
            {
                var id = ExportIndexer.GetSourceId(ExportDirectory, path);
                Sources.Add(new SourceOption(id, Path.GetFileNameWithoutExtension(path)));
            }

            DriveStatus.Text = "Диск X: подключён";
            DriveBadge.Background = System.Windows.Media.Brushes.Honeydew;
            FooterStatus.Text = Sources.Count == 0
                ? "Добавьте выгрузки .txt, .csv, .xls или .xlsx в папку exports либо подключите файл с диска X:."
                : "Источников: " + Sources.Count + ". Выберите базы и выполните глобальный поиск.";
            CountStatus.Text = "";
        }
        catch (Exception ex)
        {
            DriveStatus.Text = "Ошибка чтения диска";
            FooterStatus.Text = "Не удалось прочитать папку выгрузок: " + ex.Message;
        }
    }

    private async void ConnectExport_Click(object sender, RoutedEventArgs e)
    {
        if (!Directory.Exists(@"X:\"))
        {
            FooterStatus.Text = "Подключите диск X: перед добавлением источника.";
            return;
        }

        var picker = new OpenFileDialog
        {
            Title = "Выберите выгрузки Cronos с диска X:",
            Filter = "Выгрузки Cronos (*.txt;*.csv;*.xls;*.xlsx)|*.txt;*.csv;*.xls;*.xlsx|Все файлы (*.*)|*.*",
            Multiselect = true,
            CheckFileExists = true,
            InitialDirectory = ExportDirectory
        };
        if (picker.ShowDialog(this) != true)
            return;

        try
        {
            await Task.Run(() => ExportIndexer.AddConnectedFiles(ExportDirectory, picker.FileNames));
            await RefreshSourcesAsync();
            FooterStatus.Text = "Источники подключены. Выберите нужные слева и выполните общий поиск.";
        }
        catch (Exception ex)
        {
            FooterStatus.Text = "Не удалось подключить выгрузку: " + ex.Message;
        }
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e)
    {
        await RefreshSourcesAsync();
    }

    private async void Search_Click(object sender, RoutedEventArgs e)
    {
        await RunSearchAsync();
    }

    private async void Query_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            e.Handled = true;
            await RunSearchAsync();
        }
    }

    private void Clear_Click(object sender, RoutedEventArgs e)
    {
        QueryBox.Clear();
        Results.Clear();
        CountStatus.Text = "";
        FooterStatus.Text = "Введите поисковые признаки и нажмите «Искать».";
    }

    private async Task RunSearchAsync()
    {
        var query = QueryBox.Text.Trim();
        if (query.Length == 0)
        {
            FooterStatus.Text = "Введите имя, номер или другой поисковый признак.";
            return;
        }
        if (!Directory.Exists(@"X:\"))
        {
            DriveStatus.Text = "Диск X: отключён";
            FooterStatus.Text = "Для поиска подключите внешний диск X:.";
            Results.Clear();
            return;
        }

        var selected = Sources.Where(s => s.IsSelected).Select(s => s.Id).ToArray();
        if (selected.Length == 0)
        {
            FooterStatus.Text = "Отметьте хотя бы один источник слева.";
            return;
        }

        FooterStatus.Text = "Индексирую новые выгрузки и ищу совпадения…";
        CountStatus.Text = "";
        try
        {
            var outcome = await Task.Run(() => ExportIndexer.Search(ExportDirectory, query, selected));
            Results.Clear();
            foreach (var result in outcome.Results)
                Results.Add(result);

            CountStatus.Text = outcome.Total.ToString("N0") + " совпадений";
            FooterStatus.Text = outcome.Results.Count == 0
                ? "Совпадений не найдено. Попробуйте изменить запрос."
                : outcome.Total > outcome.Results.Count
                    ? "Показаны первые " + outcome.Results.Count + " результатов."
                    : "Поиск выполнен локально на этом компьютере.";
        }
        catch (Exception ex)
        {
            Results.Clear();
            CountStatus.Text = "";
            FooterStatus.Text = "Ошибка поиска: " + ex.Message;
        }
    }
}

public sealed class SourceOption
{
    public string Id { get; }
    public string Name { get; }
    public bool IsSelected { get; set; } = true;

    public SourceOption(string id, string name)
    {
        Id = id;
        Name = name;
    }
}

public sealed class SearchResult
{
    public string Title { get; init; } = "";
    public string Source { get; init; } = "";
    public int FieldCount { get; init; }
    public string FieldsText { get; init; } = "";
}

public sealed class SearchOutcome
{
    public long Total { get; init; }
    public List<SearchResult> Results { get; init; } = new();
}

internal static class ExportIndexer
{
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = false };
    private static readonly Regex Tokens = new(@"[\p{L}\p{N}_]+", RegexOptions.Compiled);

    public static List<string> ListDataFiles(string root)
    {
        var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (Directory.Exists(root))
        {
            var options = new EnumerationOptions
            {
                RecurseSubdirectories = true,
                IgnoreInaccessible = true,
                AttributesToSkip = FileAttributes.ReparsePoint
            };
            foreach (var extension in new[] { ".txt", ".csv", ".xls", ".xlsx" })
            {
                foreach (var path in Directory.EnumerateFiles(root, "*" + extension, options).Take(5000))
                    files.Add(Path.GetFullPath(path));
            }
        }

        var configPath = Path.Combine(root, ".connected-exports.json");
        if (File.Exists(configPath))
        {
            try
            {
                var connected = JsonSerializer.Deserialize<List<string>>(File.ReadAllText(configPath)) ?? new();
                foreach (var path in connected)
                {
                    if (File.Exists(path) && IsSupportedExport(path) && IsOnXDrive(path))
                        files.Add(Path.GetFullPath(path));
                }
            }
            catch (JsonException) { }
            catch (IOException) { }
        }
        return files.OrderBy(p => p, StringComparer.OrdinalIgnoreCase).ToList();
    }

    public static string GetSourceId(string root, string path) =>
        Path.GetFullPath(path).ToUpperInvariant();

    public static void AddConnectedFiles(string root, IEnumerable<string> paths)
    {
        if (!Directory.Exists(@"X:\"))
            throw new InvalidOperationException("Диск X: отключён.");
        var configPath = Path.Combine(root, ".connected-exports.json");
        var connected = File.Exists(configPath)
            ? JsonSerializer.Deserialize<List<string>>(File.ReadAllText(configPath)) ?? new List<string>()
            : new List<string>();

        foreach (var path in paths)
        {
            var fullPath = Path.GetFullPath(path);
            if (!IsSupportedExport(fullPath))
                throw new InvalidOperationException("Поддерживаются выгрузки .txt, .csv, .xls и .xlsx.");
            if (!File.Exists(fullPath))
                throw new FileNotFoundException("Файл выгрузки не найден.", fullPath);
            if (!IsOnXDrive(fullPath))
                throw new InvalidOperationException("Для локального хранения выберите выгрузки на диске X:.");
            if (!connected.Contains(fullPath, StringComparer.OrdinalIgnoreCase))
                connected.Add(fullPath);
        }

        File.WriteAllText(configPath,
            JsonSerializer.Serialize(connected, JsonOptions),
            new UTF8Encoding(false));
    }

    private static bool IsSupportedExport(string path)
    {
        var extension = Path.GetExtension(path);
        return extension.Equals(".txt", StringComparison.OrdinalIgnoreCase) ||
               extension.Equals(".csv", StringComparison.OrdinalIgnoreCase) ||
               extension.Equals(".xls", StringComparison.OrdinalIgnoreCase) ||
               extension.Equals(".xlsx", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsOnXDrive(string path) =>
        string.Equals(Path.GetPathRoot(Path.GetFullPath(path)), @"X:\", StringComparison.OrdinalIgnoreCase);

    private static string DatabasePath(string root) => Path.Combine(root, ".local-index.sqlite3");

    private static SqliteConnection Open(string root)
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = DatabasePath(root),
            Mode = SqliteOpenMode.ReadWriteCreate,
            Cache = SqliteCacheMode.Shared
        }.ToString());
        connection.Open();
        using var setup = connection.CreateCommand();
        setup.CommandText = @"
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS records (
    id INTEGER PRIMARY KEY,
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    title TEXT NOT NULL,
    fields_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS file_state (
    source_id TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    mtime_ticks INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING
    fts5(body, source_id UNINDEXED, tokenize='unicode61 remove_diacritics 2');";
        setup.ExecuteNonQuery();
        return connection;
    }

    public static SearchOutcome Search(string root, string text, IReadOnlyCollection<string> selectedSources)
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var files = ListDataFiles(root);
        if (files.Count == 0)
            throw new InvalidOperationException("В папке exports нет поддерживаемых выгрузок (.txt, .csv, .xls, .xlsx). Добавьте или подключите файл с диска X:.");

        using var connection = Open(root);
        RefreshIndex(connection, root, files);

        var words = Tokens.Matches(text.ToLowerInvariant().Replace('ё', 'е'))
            .Select(m => m.Value)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        if (words.Length == 0)
            return new SearchOutcome();

        var match = string.Join(" AND ", words.Select(w => "\"" + w.Replace("\"", "") + "\"*"));
        using var command = connection.CreateCommand();
        var filters = new List<string> { "search_index MATCH $query" };
        command.Parameters.AddWithValue("$query", match);

        var sourceParams = new List<string>();
        var index = 0;
        foreach (var source in selectedSources)
        {
            var parameter = "$source" + index++;
            sourceParams.Add(parameter);
            command.Parameters.AddWithValue(parameter, source);
        }
        if (sourceParams.Count == 0)
            return new SearchOutcome();
        filters.Add("records.source_id IN (" + string.Join(",", sourceParams) + ")");
        var where = string.Join(" AND ", filters);

        command.CommandText = "SELECT COUNT(*) FROM search_index JOIN records ON records.id = search_index.rowid WHERE " + where;
        var total = Convert.ToInt64(command.ExecuteScalar());

        command.CommandText = "SELECT records.title, records.source_name, records.fields_json " +
                              "FROM search_index JOIN records ON records.id = search_index.rowid " +
                              "WHERE " + where + " ORDER BY rank LIMIT 200";
        using var reader = command.ExecuteReader();
        var results = new List<SearchResult>();
        while (reader.Read())
        {
            var fields = JsonSerializer.Deserialize<Dictionary<string, string>>(reader.GetString(2)) ??
                         new Dictionary<string, string>();
            results.Add(new SearchResult
            {
                Title = reader.GetString(0),
                Source = reader.GetString(1),
                FieldCount = fields.Count,
                FieldsText = string.Join(Environment.NewLine, fields.Select(kv => kv.Key + ": " + kv.Value))
            });
        }
        return new SearchOutcome { Total = total, Results = results };
    }

    private static void RefreshIndex(SqliteConnection connection, string root, List<string> files)
    {
        var current = files.ToDictionary(p => GetSourceId(root, p), p => p, StringComparer.OrdinalIgnoreCase);
        var saved = new Dictionary<string, (long Size, long Ticks)>(StringComparer.OrdinalIgnoreCase);
        using (var readState = connection.CreateCommand())
        {
            readState.CommandText = "SELECT source_id, size, mtime_ticks FROM file_state";
            using var reader = readState.ExecuteReader();
            while (reader.Read())
                saved[reader.GetString(0)] = (reader.GetInt64(1), reader.GetInt64(2));
        }

        using (var cleanup = connection.BeginTransaction())
        {
            foreach (var stale in saved.Keys.Except(current.Keys, StringComparer.OrdinalIgnoreCase).ToArray())
                DeleteSource(connection, cleanup, stale);
            cleanup.Commit();
        }

        foreach (var pair in current)
        {
            var info = new FileInfo(pair.Value);
            var marker = (info.Length, info.LastWriteTimeUtc.Ticks);
            if (saved.TryGetValue(pair.Key, out var old) && old == marker)
                continue;

            using var transaction = connection.BeginTransaction();
            try
            {
                DeleteSource(connection, transaction, pair.Key);
                foreach (var fields in ParseFile(pair.Value))
                {
                    var title = MakeTitle(fields);
                    var body = string.Join(" ", new[] { Path.GetFileNameWithoutExtension(pair.Value) }
                        .Concat(fields.Keys).Concat(fields.Values));
                    using var insert = connection.CreateCommand();
                    insert.Transaction = transaction;
                    insert.CommandText = "INSERT INTO records(source_id, source_name, title, fields_json) " +
                                         "VALUES($id,$name,$title,$fields); SELECT last_insert_rowid();";
                    insert.Parameters.AddWithValue("$id", pair.Key);
                    insert.Parameters.AddWithValue("$name", Path.GetFileNameWithoutExtension(pair.Value));
                    insert.Parameters.AddWithValue("$title", title);
                    insert.Parameters.AddWithValue("$fields", JsonSerializer.Serialize(fields, JsonOptions));
                    var recordId = Convert.ToInt64(insert.ExecuteScalar());

                    using var fts = connection.CreateCommand();
                    fts.Transaction = transaction;
                    fts.CommandText = "INSERT INTO search_index(rowid, body, source_id) VALUES($rowid,$body,$id)";
                    fts.Parameters.AddWithValue("$rowid", recordId);
                    fts.Parameters.AddWithValue("$body", body);
                    fts.Parameters.AddWithValue("$id", pair.Key);
                    fts.ExecuteNonQuery();
                }

                using var state = connection.CreateCommand();
                state.Transaction = transaction;
                state.CommandText = "INSERT INTO file_state(source_id,size,mtime_ticks) VALUES($id,$size,$ticks) " +
                                    "ON CONFLICT(source_id) DO UPDATE SET size=excluded.size,mtime_ticks=excluded.mtime_ticks";
                state.Parameters.AddWithValue("$id", pair.Key);
                state.Parameters.AddWithValue("$size", marker.Length);
                state.Parameters.AddWithValue("$ticks", marker.Ticks);
                state.ExecuteNonQuery();
                transaction.Commit();
            }
            catch
            {
                transaction.Rollback();
                throw;
            }
        }
    }

    private static void DeleteSource(SqliteConnection connection, SqliteTransaction transaction, string source)
    {
        using var fts = connection.CreateCommand();
        fts.Transaction = transaction;
        fts.CommandText = "DELETE FROM search_index WHERE source_id=$id";
        fts.Parameters.AddWithValue("$id", source);
        fts.ExecuteNonQuery();

        using var records = connection.CreateCommand();
        records.Transaction = transaction;
        records.CommandText = "DELETE FROM records WHERE source_id=$id";
        records.Parameters.AddWithValue("$id", source);
        records.ExecuteNonQuery();

        using var state = connection.CreateCommand();
        state.Transaction = transaction;
        state.CommandText = "DELETE FROM file_state WHERE source_id=$id";
        state.Parameters.AddWithValue("$id", source);
        state.ExecuteNonQuery();
    }

    private static IEnumerable<Dictionary<string, string>> ParseFile(string path)
    {
        var extension = Path.GetExtension(path).ToLowerInvariant();
        if (extension is ".xls" or ".xlsx")
        {
            foreach (var row in ParseWorkbook(path))
                yield return row;
            yield break;
        }
        if (extension == ".csv")
        {
            foreach (var row in ParseDelimitedText(path))
                yield return row;
            yield break;
        }
        foreach (var row in ParseTextFile(path))
            yield return row;
    }

    private static IEnumerable<Dictionary<string, string>> ParseWorkbook(string path)
    {
        using var stream = File.OpenRead(path);
        using var workbook = ExcelReaderFactory.CreateReader(stream);
        do
        {
            if (!workbook.Read())
                continue;
            var headers = new string[workbook.FieldCount];
            for (var i = 0; i < headers.Length; i++)
                headers[i] = workbook.GetValue(i)?.ToString()?.Trim() ?? "";

            while (workbook.Read())
            {
                var fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (var i = 0; i < Math.Min(headers.Length, workbook.FieldCount); i++)
                {
                    if (headers[i].Length == 0)
                        continue;
                    var value = workbook.GetValue(i)?.ToString()?.Trim() ?? "";
                    if (value.Length > 0)
                        fields[headers[i]] = value;
                }
                if (fields.Count > 0)
                    yield return fields;
            }
        } while (workbook.NextResult());
    }

    private static IEnumerable<Dictionary<string, string>> ParseDelimitedText(string path)
    {
        using var sniff = OpenText(path);
        var firstLine = sniff.ReadLine() ?? "";
        var delimiters = new[] { ',', ';', Convert.ToChar(9), '|' };
        var delimiter = delimiters.OrderByDescending(d => firstLine.Count(c => c == d)).First();
        using var parser = new TextFieldParser(OpenText(path))
        {
            TextFieldType = FieldType.Delimited,
            HasFieldsEnclosedInQuotes = true
        };
        parser.SetDelimiters(delimiter.ToString());
        var headers = parser.ReadFields();
        if (headers is null || headers.Length < 2)
            yield break;
        string[]? values;
        while (!parser.EndOfData && (values = parser.ReadFields()) is not null)
        {
            var fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (var i = 0; i < Math.Min(headers.Length, values.Length); i++)
            {
                var label = headers[i]?.Trim() ?? "";
                var value = values[i]?.Trim() ?? "";
                if (label.Length > 0 && value.Length > 0)
                    fields[label] = value;
            }
            if (fields.Count > 0)
                yield return fields;
        }
    }

    private static IEnumerable<Dictionary<string, string>> ParseTextFile(string path)
    {
        using var reader = OpenText(path);
        string? firstLine;
        do { firstLine = reader.ReadLine(); } while (firstLine is not null && string.IsNullOrWhiteSpace(firstLine));
        if (firstLine is null)
            yield break;

        var first = SplitPipe(firstLine);
        var isHeader = first.Length >= 4 && (first[0].Equals("n", StringComparison.OrdinalIgnoreCase) ||
                                              first[0] == "№") &&
                       first[2].Contains("название поля", StringComparison.OrdinalIgnoreCase);
        var isRecord = isHeader || (first.Length >= 4 && int.TryParse(first[0], out _));
        if (isRecord)
        {
            var current = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var lines = isHeader ? ReadRemainder(reader) : Prepend(firstLine, reader);
            foreach (var line in lines)
            {
                if (string.IsNullOrWhiteSpace(line))
                    continue;
                var parts = SplitPipe(line);
                if (parts.Length < 4 || !int.TryParse(parts[0], out _))
                    continue;
                if (parts[0] == "0" && current.Count > 0)
                {
                    yield return current;
                    current = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                }
                var label = parts[2];
                var value = string.Join("|", parts.Skip(3)).Trim();
                if (label.Length == 0)
                    continue;
                if (current.TryGetValue(label, out var existing))
                    current[label] = existing + "; " + value;
                else
                    current[label] = value;
            }
            if (current.Count > 0)
                yield return current;
            yield break;
        }

        var headers = first;
        if (headers.Length < 2)
            yield break;
        foreach (var line in ReadRemainder(reader))
        {
            if (string.IsNullOrWhiteSpace(line))
                continue;
            var values = SplitPipe(line);
            var fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (var i = 0; i < Math.Min(headers.Length, values.Length); i++)
                if (headers[i].Length > 0)
                    fields[headers[i]] = values[i];
            if (fields.Count > 0)
                yield return fields;
        }
    }

    private static IEnumerable<string> ReadRemainder(StreamReader reader)
    {
        string? line;
        while ((line = reader.ReadLine()) is not null)
            yield return line;
    }

    private static IEnumerable<string> Prepend(string first, StreamReader reader)
    {
        yield return first;
        foreach (var line in ReadRemainder(reader))
            yield return line;
    }

    private static string[] SplitPipe(string line)
    {
        var values = line.TrimEnd('\r', '\n').Split('|').Select(v => v.Trim()).ToList();
        if (values.Count > 0 && values[^1].Length == 0)
            values.RemoveAt(values.Count - 1);
        return values.ToArray();
    }

    private static StreamReader OpenText(string path)
    {
        using var file = File.OpenRead(path);
        var sample = new byte[Math.Min(65536, (int)Math.Min(file.Length, int.MaxValue))];
        var read = file.Read(sample, 0, sample.Length);
        Encoding encoding;
        if (read >= 2 && sample[0] == 0xFF && sample[1] == 0xFE)
            encoding = Encoding.Unicode;
        else if (read >= 2 && sample[0] == 0xFE && sample[1] == 0xFF)
            encoding = Encoding.BigEndianUnicode;
        else if (read >= 3 && sample[0] == 0xEF && sample[1] == 0xBB && sample[2] == 0xBF)
            encoding = new UTF8Encoding(true);
        else
        {
            try
            {
                _ = new UTF8Encoding(false, true).GetString(sample, 0, read);
                encoding = new UTF8Encoding(false, true);
            }
            catch (DecoderFallbackException)
            {
                encoding = Encoding.GetEncoding(1251);
            }
        }
        return new StreamReader(path, encoding, true);
    }

    private static string MakeTitle(Dictionary<string, string> fields)
    {
        var selected = fields.Where(kv =>
        {
            var key = kv.Key.ToLowerInvariant();
            return key.Contains("прізвище") || key.Contains("фамили") || key == "surname" ||
                   key.Contains("ім'я") || key.Contains("имя") || key == "name" ||
                   key.Contains("по батькові") || key.Contains("отчеств");
        }).Select(kv => kv.Value.Trim()).Where(v => v.Length > 0).Take(3);
        var title = string.Join(" ", selected);
        return title.Length > 0 ? title : "Запись";
    }
}
