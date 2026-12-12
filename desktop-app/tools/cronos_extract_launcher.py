import argparse
import csv
import re
import sys
from pathlib import Path


def legacy_csv(argv):
    from crodump.Database import Database

    parser = argparse.ArgumentParser(description="Export Cronos tables with cronodump")
    parser.add_argument("bank_directory", type=Path)
    parser.add_argument("output_directory", type=Path)
    args = parser.parse_args(argv)

    database = Database(str(args.bank_directory), compact=False)
    args.output_directory.mkdir()
    for index, table in enumerate(database.enumerate_tables(files=False), start=1):
        label = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", table.tablename)
        filename = f"{index} {label[:100].strip(' .') or 'Table'}.csv"
        with (args.output_directory / filename).open("w", encoding="utf-8", newline="") as output:
            writer = csv.writer(output)
            writer.writerow([field.name for field in table.fields])
            for record in database.enumerate_records(table):
                writer.writerow([field.content for field in record.fields])
    return 0


def main():
    if sys.argv[1:2] == ["legacy-csv"]:
        return legacy_csv(sys.argv[2:])

    from cronos_extract.cli import main as extract_main

    return extract_main()


if __name__ == "__main__":
    raise SystemExit(main())
