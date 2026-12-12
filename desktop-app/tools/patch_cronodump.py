from pathlib import Path

root = Path(__file__).resolve().parents[1] / "vendor" / "cronodump" / "crodump"

readers = root / "readers.py"
source = readers.read_text(encoding="utf-8")
old = 'return self.readbytes(namelen).decode("cp1251")'
new = 'return self.readbytes(namelen).decode("cp1251", errors="replace")'
if source.count(old) != 2:
    raise SystemExit("Unexpected cronodump readers.py: expected two cp1251 name decoders")
readers.write_text(source.replace(old, new), encoding="utf-8")

database = root / "Database.py"
source = database.read_text(encoding="utf-8")
old = "password = decoded_data[12:12+pwlen].decode('cp1251')"
new = "password = decoded_data[12:12+pwlen].decode('cp1251', errors='replace')"
if source.count(old) != 1:
    raise SystemExit("Unexpected cronodump Database.py: password decoder changed")
database.write_text(source.replace(old, new), encoding="utf-8")

converter = root / "croconvert.py"
source = converter.read_text(encoding="utf-8")
old = "cargs.silent = True"
new = "cargs.silent = True\n        cargs.compact = args.compact"
if source.count(old) != 2:
    raise SystemExit("Unexpected cronodump croconvert.py: recovery argument setup changed")
converter.write_text(source.replace(old, new), encoding="utf-8")
print("Applied Windows-1251 and recovery-mode compatibility fixes.")
