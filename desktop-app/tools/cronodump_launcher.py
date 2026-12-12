import argparse
import csv
import re
import sys
from pathlib import Path


def main():
    from crodump.Database import Database

    parser = argparse.ArgumentParser(description="Export Cronos tables with cronodump")
    parser.add_argument("bank_directory", type=Path)
    parser.add_argument("output_directory", type=Path)
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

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
    if not any(args.output_directory.iterdir()):
        raise SystemExit("cronodump found no readable tables in this bank.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
