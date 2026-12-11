# Cronos Desk for Windows

A separate Windows desktop application for opening a Cronos database folder, searching every converted table, and reading delimited text exports. Files are processed on the user's computer. The application does not upload database contents.

## What it reads

### Cronos database

Choose the folder that contains the matching CroBank.dat, CroBank.tad, CroStru.dat, and CroStru.tad files. The bundled croconvert utility converts the database tables to temporary CSV files. The app reads those files into memory, then removes the temporary conversion folder.

The converter is the MIT-licensed alephdata/cronodump project, pinned in the Windows build workflow. It supports many Cronos databases, but not every protected or historical variant. When it fails, the app shows the converter's diagnostic and a short list of likely causes.

### Text export

If a folder contains .txt, .csv, or .tsv files and no CroBank.dat, the app imports those files as delimited tables. It detects pipe, tab, semicolon, or comma separators from the header. UTF-8 and Windows-1251 text are supported.

## Search and export

- One search covers all loaded tables and all fields.
- Press Search with an empty query to show all records. Large result sets are paged; Save CSV exports every match, not only the visible page.
- Record contents stay in memory until the app closes. Temporary Cronos conversion files are deleted after import.

## Build

The Build Cronos Desk for Windows GitHub Actions workflow checks out this app and the pinned cronodump source, packages the converter, then creates a portable Windows executable. Download the CronosDesk-Windows-x64 artifact from the workflow run.

## Privacy

Do not put real databases or exports in the Git repository. The build contains only application code and the converter. Keep personal data on your own computer.
