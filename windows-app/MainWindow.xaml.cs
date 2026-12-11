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
    private readonly SemaphoreSlim _searchGate = new(1, 1);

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
            if (SearchModeBox.SelectedIndex == 7)
        {
            await RunDemoRuUaAsync(query);
            return;
        }

        if (!Directory.Exists(@"X:\"))
            {
                DriveStatus.Text = "Диск X: отключён";
                DriveBadge.Background = System.Windows.Media.Brushes.MistyRose;
                FooterStatus.Text = "Подключите внешний диск X: и нажмите «Обновить список».";
                Sources.Clear();
                return;
            }

            Directory.CreateDirectory(ExportDirectory);
            var paths = await Task.Run(() => ExportIndexer.ListSourceFolders(ExportDirectory));
            var savedSelection = ExportIndexer.LoadSelectedFolders(ExportDirectory);
            Sources.Clear();
            foreach (var path in paths)
            {
                var id = Path.GetFullPath(path).ToUpperInvariant();
                var source = new SourceOption(
                    id,
                    ExportIndexer.GetFolderDisplayName(ExportDirectory, path),
                    savedSelection is null || savedSelection.Contains(id));
                source.SelectionChanged += (_, _) =>
                {
                    try
                    {
                        ExportIndexer.SaveSelectedFolders(
                            ExportDirectory,
                            Sources.Where(item => item.IsSelected).Select(item => item.Id));
                    }
                    catch (Exception ex)
                    {
                        FooterStatus.Text = "Не удалось сохранить выбранные папки: " + ex.Message;
                    }
                };
                Sources.Add(source);
            }

            DriveStatus.Text = "Диск X: подключён";
            DriveBadge.Background = System.Windows.Media.Brushes.Honeydew;
            FooterStatus.Text = Sources.Count == 0
                ? "Подключите папки банков Cronos на диске X:."
                : "Папок-источников: " + Sources.Count + ". Выберите банки и выполните глобальный поиск.";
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

        var picker = new OpenFolderDialog
        {
            Title = "Выберите папки банков Cronos на диске X:",
            Multiselect = true,
            InitialDirectory = ExportDirectory
        };
        if (picker.ShowDialog(this) != true)
            return;

        try
        {
            await Task.Run(() => ExportIndexer.AddConnectedFolders(ExportDirectory, picker.FolderNames));
            await RefreshSourcesAsync();
            FooterStatus.Text = "Папки подключены. Отметьте нужные банки слева и выполните поиск.";
        }
        catch (Exception ex)
        {
            FooterStatus.Text = "Не удалось подключить папку: " + ex.Message;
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

        if (!await _searchGate.WaitAsync(0))
        {
            FooterStatus.Text = "Поиск уже выполняется. Дождитесь завершения.";
            return;
        }

        SearchButton.IsEnabled = false;
        ClearButton.IsEnabled = false;
        QueryBox.IsEnabled = false;
        SearchModeBox.IsEnabled = false;
        SourceList.IsEnabled = false;
        ProgressPanel.Visibility = Visibility.Visible;
        SearchProgressBar.Value = 0;
        ProgressPercent.Text = "0%";
        ProgressMessage.Text = "Подготовка файлов…";
        MarqueeProgress.Visibility = Visibility.Visible;
        FooterStatus.Text = "Индексирую выбранные папки. Повторный запуск поиска временно заблокирован…";
        CountStatus.Text = "";
        var searchProgress = new Progress<IndexProgress>(state =>
        {
            SearchProgressBar.Value = Math.Clamp(state.Percent, 0, 100);
            ProgressPercent.Text = Math.Round(state.Percent).ToString("0") + "%";
            ProgressMessage.Text = state.Message;
        });
        try
        {
            var outcome = await Task.Run(() => ExportIndexer.Search(ExportDirectory, query, selected, (SearchModeBox.SelectedIndex switch
            {
                1 => SearchMode.Surname,
                2 => SearchMode.FirstName,
                3 => SearchMode.MiddleName,
                4 => SearchMode.BirthDate,
                5 => SearchMode.TaxId,
                6 => SearchMode.Phone,
                _ => SearchMode.All
            }), searchProgress));
            Results.Clear();
            foreach (var result in outcome.Results)
                Results.Add(result);

            SearchProgressBar.Value = 100;
            ProgressPercent.Text = "100%";
            ProgressMessage.Text = "Поиск завершён";
            MarqueeProgress.Visibility = Visibility.Collapsed;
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
            ProgressMessage.Text = "Поиск остановлен из-за ошибки";
            MarqueeProgress.Visibility = Visibility.Collapsed;
            FooterStatus.Text = "Ошибка поиска: " + ex.Message;
        }
        finally
        {
            SearchButton.IsEnabled = true;
            ClearButton.IsEnabled = true;
            QueryBox.IsEnabled = true;
            SearchModeBox.IsEnabled = true;
            SourceList.IsEnabled = true;
            _searchGate.Release();
        }
    }

    private async Task RunDemoRuUaAsync(string query)
    {
        SearchButton.IsEnabled = false;
        ClearButton.IsEnabled = false;
        QueryBox.IsEnabled = false;
        SearchModeBox.IsEnabled = false;
        ProgressPanel.Visibility = Visibility.Visible;
        MarqueeProgress.Visibility = Visibility.Collapsed;
        SearchProgressBar.Value = 0;
        ProgressPercent.Text = "0%";
        ProgressMessage.Text = "Сопоставляю демо-варианты RU/UA…";
        Results.Clear();
        CountStatus.Text = "";

        var demoRecords = new[]
        {
            ("Иваненко", "ПБ · демо"),
            ("Іваненко", "ЦВК · демо"),
            ("Семёнов", "ПБ · демо"),
            ("Семенов", "ЦВК · демо"),
            ("Ковалёв", "ПБ · демо"),
            ("Ковалев", "ЦВК · демо")
        };

        try
        {
            var normalizedQuery = NormalizeDemoSurname(query);
            for (var i = 0; i < demoRecords.Length; i++)
            {
                await Task.Delay(80);
                var percent = (i + 1) * 100.0 / demoRecords.Length;
                SearchProgressBar.Value = percent;
                ProgressPercent.Text = Math.Round(percent).ToString("0") + "%";
                ProgressMessage.Text = "Проверяю искусственную запись " + (i + 1) + " из " + demoRecords.Length;
            }

            if (normalizedQuery.Length >= 3)
            {
                foreach (var item in demoRecords)
                {
                    var normalizedSurname = NormalizeDemoSurname(item.Item1);
                    if (!normalizedSurname.Contains(normalizedQuery, StringComparison.Ordinal) &&
                        !normalizedQuery.Contains(normalizedSurname, StringComparison.Ordinal))
                        continue;

                    Results.Add(new SearchResult
                    {
                        Title = item.Item1,
                        Source = item.Item2,
                        FieldCount = 1,
                        FieldsText = "Фамилия: " + item.Item1 + Environment.NewLine +
                                     "Источник: " + item.Item2 + Environment.NewLine +
                                     "Совпадение: нормализованная форма RU/UA"
                    });
                }
            }

            ProgressMessage.Text = "Демо-поиск завершён";
            CountStatus.Text = Results.Count + " совпадений";
            FooterStatus.Text = Results.Count == 0
                ? "В шести искусственных записях совпадений нет. Попробуйте Иваненко, Семёнов или Ковалёв."
                : "Найдено в демонстрационных данных. Подключённые папки не читались.";
        }
        finally
        {
            SearchButton.IsEnabled = true;
            ClearButton.IsEnabled = true;
            QueryBox.IsEnabled = true;
            SearchModeBox.IsEnabled = true;
        }
    }

    private static string NormalizeDemoSurname(string value)
    {
        var normalized = new StringBuilder();
        foreach (var character in value.ToLowerInvariant())
        {
            var mapped = character switch
            {
                'ё' or 'є' => 'е',
                'і' or 'ы' or 'ї' => 'и',
                'ґ' => 'г',
                'ъ' or 'ь' or '\'' or 'ʼ' => '\0',
                _ => character
            };
            if (mapped != '\0' && char.IsLetter(mapped))
                normalized.Append(mapped);
        }
        return normalized.ToString();
    }
}

public sealed class SourceOption
{
    private bool _isSelected;

    public string Id { get; }
    public string Name { get; }
    public event EventHandler? SelectionChanged;

    public bool IsSelected
    {
        get => _isSelected;
        set
        {
            if (_isSelected == value)
                return;
            _isSelected = value;
            SelectionChanged?.Invoke(this, EventArgs.Empty);
        }
    }

    public SourceOption(string id, string name, bool isSelected)
    {
        Id = id;
        Name = name;
        _isSelected = isSelected;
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

public sealed record IndexProgress(double Percent, string Message);

public enum SearchMode
{
    All,
    Surname,
    FirstName,
    MiddleName,
    BirthDate,
    TaxId,
    Phone,
    DemoRuUa
}

internal static class ExportIndexer
{
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = false };
    private static readonly Regex Tokens = new(@"[\p{L}\p{N}_]+", RegexOptions.Compiled);

    public static List<string> ListSourceFolders(string root)
    {
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var configPath = Path.Combine(root, ".connected-source-folders.json");
        if (File.Exists(configPath))
        {
            try
            {
                var connected = JsonSerializer.Deserialize<List<string>>(File.ReadAllText(configPath)) ?? new();
                foreach (var path in connected)
                    if (Directory.Exists(path) && IsOnXDrive(path) && !IsDriveRoot(path))
                        AddSourceFolderOrChildren(folders, path);
            }
            catch (JsonException) { }
            catch (IOException) { }
        }

        // Keep compatibility with earlier file-based connections by exposing their parent folder.
        var fileConfigPath = Path.Combine(root, ".connected-exports.json");
        if (File.Exists(fileConfigPath))
        {
            try
            {
                var connected = JsonSerializer.Deserialize<List<string>>(File.ReadAllText(fileConfigPath)) ?? new();
                foreach (var path in connected)
                    if (File.Exists(path) && IsSupportedExport(path) && IsOnXDrive(path))
                        AddSourceFolderOrChildren(folders, Path.GetDirectoryName(Path.GetFullPath(path))!);
            }
            catch (JsonException) { }
            catch (IOException) { }
        }

        if (Directory.Exists(root))
            AddSourceFolderOrChildren(folders, root);

        return folders.OrderBy(p => p, StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static void AddSourceFolderOrChildren(HashSet<string> folders, string path)
    {
        var fullPath = Path.GetFullPath(path);
        if (HasSupportedExport(fullPath, directOnly: true))
        {
            folders.Add(fullPath);
            return;
        }

        try
        {
            foreach (var child in Directory.EnumerateDirectories(fullPath))
            {
                if (HasSupportedExport(child, directOnly: false))
                    folders.Add(Path.GetFullPath(child));
            }
        }
        catch (UnauthorizedAccessException) { }
        catch (IOException) { }
    }

    private static bool HasSupportedExport(string folder, bool directOnly)
    {
        if (!Directory.Exists(folder))
            return false;
        var options = new EnumerationOptions
        {
            RecurseSubdirectories = !directOnly,
            IgnoreInaccessible = true,
            AttributesToSkip = FileAttributes.ReparsePoint
        };
        foreach (var extension in new[] { ".txt", ".csv", ".xls", ".xlsx" })
        {
            try
            {
                if (Directory.EnumerateFiles(folder, "*" + extension, options).Any())
                    return true;
            }
            catch (UnauthorizedAccessException) { }
            catch (IOException) { }
        }
        return false;
    }

    public static string GetFolderDisplayName(string root, string folder)
    {
        var full = Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        return full.Equals(Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
            StringComparison.OrdinalIgnoreCase)
            ? Path.GetFileName(root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))
            : Path.GetFileName(full);
    }

    public static List<string> ListDataFiles(string root, IEnumerable<string>? selectedFolders = null)
    {
        var folders = (selectedFolders ?? ListSourceFolders(root))
            .Where(Directory.Exists)
            .Select(Path.GetFullPath)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var options = new EnumerationOptions
        {
            RecurseSubdirectories = true,
            IgnoreInaccessible = true,
            AttributesToSkip = FileAttributes.ReparsePoint
        };
        foreach (var folder in folders)
        {
            foreach (var extension in new[] { ".txt", ".csv", ".xls", ".xlsx" })
            {
                foreach (var path in Directory.EnumerateFiles(folder, "*" + extension, options))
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
                    if (File.Exists(path) && IsSupportedExport(path) && IsOnXDrive(path) &&
                        (selectedFolders is null || folders.Any(folder => IsPathWithin(folder, path))))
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

    public static HashSet<string>? LoadSelectedFolders(string root)
    {
        var path = Path.Combine(root, ".selected-source-folders.json");
        if (!File.Exists(path))
            return null;
        try
        {
            var selected = JsonSerializer.Deserialize<List<string>>(File.ReadAllText(path));
            return selected is null
                ? new HashSet<string>(StringComparer.OrdinalIgnoreCase)
                : new HashSet<string>(selected.Select(p => Path.GetFullPath(p).ToUpperInvariant()),
                    StringComparer.OrdinalIgnoreCase);
        }
        catch (JsonException)
        {
            return null;
        }
        catch (IOException)
        {
            return null;
        }
    }

    public static void SaveSelectedFolders(string root, IEnumerable<string> selected)
    {
        var path = Path.Combine(root, ".selected-source-folders.json");
        var values = selected
            .Where(Directory.Exists)
            .Select(p => Path.GetFullPath(p).ToUpperInvariant())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(p => p, StringComparer.OrdinalIgnoreCase)
            .ToArray();
        File.WriteAllText(path, JsonSerializer.Serialize(values, JsonOptions), new UTF8Encoding(false));
    }

    public static void AddConnectedFolders(string root, IEnumerable<string> paths)
    {
        if (!Directory.Exists(@"X:\"))
            throw new InvalidOperationException("Диск X: отключён.");
        var configPath = Path.Combine(root, ".connected-source-folders.json");
        var connected = File.Exists(configPath)
            ? JsonSerializer.Deserialize<List<string>>(File.ReadAllText(configPath)) ?? new List<string>()
            : new List<string>();

        foreach (var path in paths)
        {
            var fullPath = Path.GetFullPath(path);
            if (!Directory.Exists(fullPath))
                throw new DirectoryNotFoundException("Папка банка не найдена: " + fullPath);
            if (!IsOnXDrive(fullPath) || IsDriveRoot(fullPath))
                throw new InvalidOperationException("Выберите папку банка на диске X:, а не корень диска.");
            if (!connected.Contains(fullPath, StringComparer.OrdinalIgnoreCase))
                connected.Add(fullPath);
        }

        File.WriteAllText(configPath,
            JsonSerializer.Serialize(connected, JsonOptions),
            new UTF8Encoding(false));
    }

    private static string GetTableDisplayName(string fileName) =>
        fileName.Trim() switch
        {
            "1" => "people",
            "2" => "phone",
            "3" => "people_phone",
            "4" => "address",
            "5" => "passport",
            "7" => "anketa",
            "8" => "Временная",
            _ => fileName
        };

    private static bool IsDriveRoot(string path)
    {
        var full = Path.GetFullPath(path);
        return string.Equals(full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar,
            Path.GetPathRoot(full), StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsPathWithin(string folder, string path)
    {
        var parent = Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                    + Path.DirectorySeparatorChar;
        var child = Path.GetFullPath(path);
        return child.StartsWith(parent, StringComparison.OrdinalIgnoreCase);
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
            Mode = SqliteOpenMode.ReadWriteCreate
        }.ToString());
        connection.Open();
        using var setup = connection.CreateCommand();
        setup.CommandText = @"
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA busy_timeout=30000;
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

    public static SearchOutcome Search(string root, string text, IReadOnlyCollection<string> selectedSources,
        SearchMode mode = SearchMode.All, IProgress<IndexProgress>? progress = null)
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var folders = selectedSources
            .Where(Directory.Exists)
            .Select(Path.GetFullPath)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        if (folders.Length == 0)
            throw new InvalidOperationException("Отметьте подключённые папки банков.");

        var files = ListDataFiles(root, folders);
        if (files.Count == 0)
            throw new InvalidOperationException("В выбранных папках не найдены выгрузки .txt, .csv, .xls или .xlsx.");

        var fileSourceIds = files.Select(path => GetSourceId(root, path)).ToArray();
        using var connection = Open(root);
        progress?.Report(new IndexProgress(0, "Подготовка индекса…"));
        RefreshIndex(connection, root, files, folders, progress);
        progress?.Report(new IndexProgress(99, "Поиск по индексу…"));

        var words = Tokens.Matches(text.ToLowerInvariant().Replace('ё', 'е'))
            .Select(m => m.Value)
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        if (words.Length == 0)
        {
            progress?.Report(new IndexProgress(100, "Поиск завершён"));
            return new SearchOutcome();
        }

        var match = string.Join(" AND ", words.Select(w => "\"" + w.Replace("\"", "") + "\"*"));
        using var command = connection.CreateCommand();
        var filters = new List<string> { "search_index MATCH $query" };
        command.Parameters.AddWithValue("$query", match);

        var sourceParams = new List<string>();
        var index = 0;
        foreach (var source in fileSourceIds)
        {
            var parameter = "$source" + index++;
            sourceParams.Add(parameter);
            command.Parameters.AddWithValue(parameter, source);
        }
        if (sourceParams.Count == 0)
            return new SearchOutcome();
        filters.Add("records.source_id IN (" + string.Join(",", sourceParams) + ")");
        var where = string.Join(" AND ", filters);

        command.CommandText = "SELECT records.title, records.source_name, records.fields_json " +
                              "FROM search_index JOIN records ON records.id = search_index.rowid " +
                              "WHERE " + where + " ORDER BY rank";
        using var reader = command.ExecuteReader();
        var results = new List<SearchResult>();
        long total = 0;
        while (reader.Read())
        {
            var fields = JsonSerializer.Deserialize<Dictionary<string, string>>(reader.GetString(2)) ??
                         new Dictionary<string, string>();
            var matchedFields = FilterMatchedFields(fields, words, mode);
            if (matchedFields.Count == 0)
                continue;

            total++;
            if (results.Count < 200)
            {
                results.Add(new SearchResult
                {
                    Title = reader.GetString(0),
                    Source = reader.GetString(1),
                    FieldCount = matchedFields.Count,
                    FieldsText = string.Join(Environment.NewLine, matchedFields.Select(kv => kv.Key + ": " + kv.Value))
                });
            }
        }
        progress?.Report(new IndexProgress(100, "Поиск завершён"));
        return new SearchOutcome { Total = total, Results = results };
    }

    private static Dictionary<string, string> FilterMatchedFields(
        Dictionary<string, string> fields, string[] words, SearchMode mode)
    {
        static string Key(string value) => value.ToLowerInvariant().Replace('ё', 'е');

        bool IsSurname(string key)
        {
            var k = Key(key);
            return k.Contains("surname") || k.Contains("lastname") || k.Contains("прізв") ||
                   k.Contains("фамил") || k.Contains("фаміл");
        }

        bool IsFirstName(string key)
        {
            var k = Key(key);
            return k == "name" || k == "firstname" || k.Contains("first_name") ||
                   k == "имя" || k == "ім'я" || k == "імя";
        }

        bool IsMiddleName(string key)
        {
            var k = Key(key);
            return k.Contains("middlename") || k.Contains("middle_name") ||
                   k.Contains("отчеств") || k.Contains("по батьков") || k.Contains("по-батьков");
        }

        bool IsBirthDate(string key)
        {
            var k = Key(key);
            return k == "dateb" || k.Contains("birth") || k.Contains("date of birth") ||
                   k.Contains("дата народ") || k.Contains("дата рожден") || k.Contains("датанарод");
        }

        bool IsTaxId(string key)
        {
            var k = Key(key);
            return k == "inn" || k == "ipn" || k.Contains("рнокпп") || k.Contains("іпн") ||
                   k.Contains("инн") || k.Contains("taxid") || k.Contains("tax_id");
        }

        bool IsPhone(string key)
        {
            var k = Key(key);
            return k.Contains("phone") || k.Contains("телефон") || k.Contains("mobile") ||
                   k.Contains("мобіл") || k == "tel" || k.Contains("номер телефона");
        }

        bool IsSelectedField(string key) => mode switch
        {
            SearchMode.Surname => IsSurname(key),
            SearchMode.FirstName => IsFirstName(key),
            SearchMode.MiddleName => IsMiddleName(key),
            SearchMode.BirthDate => IsBirthDate(key),
            SearchMode.TaxId => IsTaxId(key),
            SearchMode.Phone => IsPhone(key),
            _ => true
        };

        var candidates = fields.Where(pair => IsSelectedField(pair.Key)).ToArray();
        if (candidates.Length == 0)
            return new Dictionary<string, string>();

        static string Normalize(string value) => value.ToLowerInvariant().Replace('ё', 'е');

        if (mode == SearchMode.Phone)
        {
            var query = new string(string.Concat(words).Where(char.IsDigit).ToArray());
            if (query.Length == 0)
                return new Dictionary<string, string>();
            return candidates.Where(pair =>
            {
                var digits = new string(pair.Value.Where(char.IsDigit).ToArray());
                return digits.Contains(query, StringComparison.Ordinal);
            }).ToDictionary(pair => pair.Key, pair => pair.Value);
        }

        if (mode == SearchMode.All)
        {
            var allValues = Normalize(string.Join(" ", candidates.Select(pair => pair.Value)));
            if (!words.All(word => allValues.Contains(Normalize(word), StringComparison.Ordinal)))
                return new Dictionary<string, string>();
            return candidates.Where(pair => words.Any(word =>
                    Normalize(pair.Value).Contains(Normalize(word), StringComparison.Ordinal)))
                .ToDictionary(pair => pair.Key, pair => pair.Value);
        }

        var matching = candidates.Where(pair => words.All(word =>
                Normalize(pair.Value).Contains(Normalize(word), StringComparison.Ordinal)))
            .ToDictionary(pair => pair.Key, pair => pair.Value);
        return matching;
    }

    private static void RefreshIndex(SqliteConnection connection, string root, List<string> files,
        IReadOnlyCollection<string> selectedFolders, IProgress<IndexProgress>? progress)
    {
        var current = files.ToDictionary(p => GetSourceId(root, p), p => p, StringComparer.OrdinalIgnoreCase);
        var totalBytes = Math.Max(1L, files.Sum(path => new FileInfo(path).Length));
        long completedBytes = 0;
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
            foreach (var stale in saved.Keys
                         .Where(id => selectedFolders.Any(folder => IsPathWithin(folder, id)))
                         .Except(current.Keys, StringComparer.OrdinalIgnoreCase)
                         .ToArray())
                DeleteSource(connection, cleanup, stale);
            cleanup.Commit();
        }

        foreach (var pair in current)
        {
            var bankFolder = selectedFolders
                .Where(folder => IsPathWithin(folder, pair.Value))
                .OrderByDescending(folder => folder.Length)
                .FirstOrDefault();
            var bankName = bankFolder is null ? "" : GetFolderDisplayName(root, bankFolder);
            var tableName = GetTableDisplayName(Path.GetFileNameWithoutExtension(pair.Value));
            var sourceName = bankName.Length == 0 ? tableName : bankName + " · " + tableName;

            var info = new FileInfo(pair.Value);
            var marker = (info.Length, info.LastWriteTimeUtc.Ticks);
            if (saved.TryGetValue(pair.Key, out var old) && old == marker)
            {
                completedBytes += marker.Length;
                ReportIndexProgress(progress, completedBytes, totalBytes, "Проверено: " + sourceName);
                continue;
            }

            using var transaction = connection.BeginTransaction();
            try
            {
                DeleteSource(connection, transaction, pair.Key);
                long lastReportedPosition = 0;
                foreach (var fields in ParseFile(pair.Value, position =>
                {
                    var safePosition = Math.Clamp(position, 0, marker.Length);
                    if (safePosition - lastReportedPosition < 512 * 1024 &&
                        safePosition < marker.Length)
                        return;
                    lastReportedPosition = safePosition;
                    ReportIndexProgress(progress, completedBytes + safePosition, totalBytes,
                        "Индексирую: " + sourceName);
                }))
                {
                    var title = MakeTitle(fields);
                    var body = string.Join(" ", new[] { Path.GetFileNameWithoutExtension(pair.Value) }
                        .Concat(fields.Keys).Concat(fields.Values));
                    using var insert = connection.CreateCommand();
                    insert.Transaction = transaction;
                    insert.CommandText = "INSERT INTO records(source_id, source_name, title, fields_json) " +
                                         "VALUES($id,$name,$title,$fields); SELECT last_insert_rowid();";
                    insert.Parameters.AddWithValue("$id", pair.Key);
                    insert.Parameters.AddWithValue("$name", sourceName);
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
                completedBytes += marker.Length;
                ReportIndexProgress(progress, completedBytes, totalBytes, "Готово: " + sourceName);
            }
            catch
            {
                transaction.Rollback();
                throw;
            }
        }
    }

    private static void ReportIndexProgress(IProgress<IndexProgress>? progress, long completedBytes,
        long totalBytes, string message)
    {
        var percent = Math.Clamp(completedBytes / (double)Math.Max(1L, totalBytes) * 100.0, 0.0, 99.0);
        progress?.Report(new IndexProgress(percent, message));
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

    private static IEnumerable<Dictionary<string, string>> ParseFile(string path, Action<long>? reportProgress = null)
    {
        var extension = Path.GetExtension(path).ToLowerInvariant();
        if (extension is ".xls" or ".xlsx")
        {
            foreach (var row in ParseWorkbook(path, reportProgress))
                yield return row;
            yield break;
        }
        if (extension == ".csv")
        {
            foreach (var row in ParseDelimitedText(path, reportProgress))
                yield return row;
            yield break;
        }
        foreach (var row in ParseTextFile(path, reportProgress))
            yield return row;
    }

    private static IEnumerable<Dictionary<string, string>> ParseWorkbook(string path, Action<long>? reportProgress)
    {
        using var stream = File.OpenRead(path);
        using var workbook = ExcelReaderFactory.CreateReader(stream);
        long rowCount = 0;
        do
        {
            if (!workbook.Read())
                continue;
            var headers = new string[workbook.FieldCount];
            for (var i = 0; i < headers.Length; i++)
                headers[i] = workbook.GetValue(i)?.ToString()?.Trim() ?? "";

            while (workbook.Read())
            {
                if ((++rowCount & 1023) == 0)
                    reportProgress?.Invoke(stream.Position);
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
        reportProgress?.Invoke(stream.Position);
    }

    private static IEnumerable<Dictionary<string, string>> ParseDelimitedText(string path, Action<long>? reportProgress)
    {
        using var sniff = OpenText(path);
        var firstLine = sniff.ReadLine() ?? "";
        var delimiters = new[] { ',', ';', Convert.ToChar(9), '|' };
        var delimiter = delimiters.OrderByDescending(d => firstLine.Count(c => c == d)).First();
        using var textReader = OpenText(path);
        using var parser = new TextFieldParser(textReader)
        {
            TextFieldType = FieldType.Delimited,
            HasFieldsEnclosedInQuotes = true
        };
        parser.SetDelimiters(delimiter.ToString());
        var headers = parser.ReadFields();
        if (headers is null || headers.Length < 2)
            yield break;
        string[]? values;
        long rowCount = 0;
        while (!parser.EndOfData && (values = parser.ReadFields()) is not null)
        {
            if ((++rowCount & 511) == 0)
                reportProgress?.Invoke(textReader.BaseStream.Position);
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
        reportProgress?.Invoke(textReader.BaseStream.Position);
    }

    private static IEnumerable<Dictionary<string, string>> ParseTextFile(string path, Action<long>? reportProgress)
    {
        using var reader = OpenText(path);
        long lineCount = 0;
        reportProgress?.Invoke(reader.BaseStream.Position);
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
                if ((++lineCount & 1023) == 0)
                    reportProgress?.Invoke(reader.BaseStream.Position);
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
            reportProgress?.Invoke(reader.BaseStream.Position);
            yield break;
        }

        var headers = first;
        if (headers.Length < 2)
            yield break;
        foreach (var line in ReadRemainder(reader))
        {
            if ((++lineCount & 1023) == 0)
                reportProgress?.Invoke(reader.BaseStream.Position);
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
        reportProgress?.Invoke(reader.BaseStream.Position);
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
