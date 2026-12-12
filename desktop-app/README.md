# Cronos Desk for Windows

A separate Windows desktop application for opening a Cronos database folder, searching every imported table, and reading delimited text exports. Files are processed on the user's computer; the app does not upload database contents.

## Cronos database

Choose the folder that contains the matching `CroBank`, `CroIndex`, and `CroStru` `.dat/.tad` files. The app checks the `CroFile` headers before conversion.

The bundled converter is `cronos-extract` 1.1.0, an MIT-licensed continuation of `alephdata/cronodump`. It first tries the default key and then attempts recovery using the database's `CroStru`, `CroBank/CroIndex`, and (when selected) the Cronos installation's `CroSys`.

For a protected database, click **Папка Cronos** and select the Cronos program folder containing `CroSys.dat` and `CroSys.tad`, then open the database folder. The installation folder and database folder are separate inputs.

The converter supports many Cronos databases, but not every variant. When it cannot read one, the app displays converter diagnostics.

## Text export

If a folder contains `.txt`, `.csv`, or `.tsv` files and no `CroBank.dat`, the app imports those files as delimited tables. It detects pipe, tab, semicolon, or comma separators from the header. UTF-8 and Windows-1251 text are supported.

## Search and export

- One search covers all loaded tables and all fields.
- Search with an empty query shows all records. Large result sets are paged; Save CSV exports every match.
- Record contents stay in memory until the app closes. Temporary Cronos conversion files are deleted after import.

## Build

The Windows Actions workflow packages `cronos-extract` and the Electron app into one portable executable. Download the `CronosDesk-Windows-x64` artifact from the workflow run.

## Privacy

Do not put real databases or exports in the Git repository. The build contains only application code and the converter. Keep database contents on your own computer.
