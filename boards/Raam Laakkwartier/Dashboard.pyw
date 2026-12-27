"""Lokaal fotobeheer voor Raam Laakkwartier. Dubbelklik in Verkenner."""
import calendar
import json
import runpy
import shutil
import tempfile
import tkinter as tk
import webbrowser
from datetime import datetime
from pathlib import Path
from urllib.parse import quote
from tkinter import filedialog, messagebox, ttk

ROOT = Path(__file__).resolve().parent
ARCHIVE = Path.home() / "Documents" / "Raam Laakkwartier - archief"
FILES = ("photos-data.json", "photos.js")
BG, PANEL, INK, SOFT, ACCENT = "#151719", "#202326", "#f7f7f6", "#b9bec2", "#f0b879"
MONTHS = "januari februari maart april mei juni juli augustus september oktober november december".split()


def read_date(item):
    return datetime.fromisoformat(item["date"])


def by_date(items):
    return sorted(items, key=lambda k: (-items[k]["sort"], k.lower()))


def plain(name):
    if not name or Path(name).name != name or ":" in name or name in (".", ".."):
        raise ValueError("Ongeldige bestandsnaam.")
    return name


class Gallery:
    def __init__(self, base=ROOT, archive=ARCHIVE):
        self.base, self.archive = base, archive
        self.web = base / "web"
        self.tools = runpy.run_path(str(base / "update-photos.py"))
        self.reload()

    def snapshot(self):
        return [(self.base / name).read_bytes() for name in FILES]

    def reload(self):
        self.previous = self.snapshot()
        self.items = json.loads(self.previous[0].decode("utf-8-sig"))
        for key, entry in self.items.items():
            plain(key)
            if not (self.web / plain(entry["web_name"])).is_file():
                raise ValueError(f"Webfoto ontbreekt: {key}")
            read_date(entry)
        self.hidden = {}
        if self.archive.exists():
            for path in self.archive.iterdir():
                if path.suffix.lower() not in self.tools["PHOTO_EXTENSIONS"] or not path.is_file():
                    continue
                meta = self.archive / (path.name + ".json")
                if meta.exists():
                    self.hidden[path.name] = json.loads(meta.read_text(encoding="utf-8"))
                else:
                    self.hidden[path.name] = self.info(path, path.name)

    def info(self, path, name):
        dt, source = self.tools["photo_date"](path)
        return dict(date=dt.isoformat(), source=source, sort=int(dt.timestamp()*1000), web_name=name)

    def save(self, data):
        # Reuse the site's formatting and sorting, without scanning or changing original photos.
        with tempfile.TemporaryDirectory(dir=self.base) as tmp:
            stage = Path(tmp)
            photos = []
            for key in by_date(data):
                item = data[key]
                name = plain(item["web_name"])
                if not (self.web / name).is_file():
                    raise ValueError(f"Webfoto ontbreekt: {name}")
                photos.append(dict(item, src="./web/" + quote(name)))
            self.tools["write_photo_data"](stage, data)
            self.tools["write_manifest"](stage, photos)
            if self.snapshot() != self.previous:
                raise ValueError("De galerij is intussen gewijzigd. Open het dashboard opnieuw.")
            (stage / "herstel").write_bytes(self.previous[0])
            (stage / FILES[0]).replace(self.base / FILES[0])
            try:
                (stage / FILES[1]).replace(self.base / FILES[1])
            except Exception:
                (stage / "herstel").replace(self.base / FILES[0])
                raise
        self.items = data
        self.previous = self.snapshot()

    def change_date(self, key, value):
        try:
            day = datetime.strptime(value.strip(), "%d-%m-%Y").date()
        except ValueError:
            raise ValueError("Kies een geldige datum, bijvoorbeeld 24-12-2026.") from None
        old = self.items[key]
        dt = datetime.combine(day, read_date(old).time()).astimezone()
        self.save({**self.items, key: dict(old, date=dt.isoformat(),
                   sort=int(dt.timestamp()*1000), source="manual")})

    def add(self, paths):
        from PIL import Image, ImageOps
        data = self.items.copy()
        added = []
        taken = {p.name.casefold() for p in self.web.iterdir()} | {n.casefold() for n in data}
        with tempfile.TemporaryDirectory(dir=self.base) as tmp:
            for path in paths:
                if path.suffix.lower() not in self.tools["PHOTO_EXTENSIONS"]:
                    raise ValueError(f"Onbekend bestandstype: {path.name}")
                name = path.name if path.suffix.lower() in (".jpg", ".jpeg") else path.stem + ".jpg"
                if name.casefold() in taken:
                    raise ValueError(f"{name} bestaat al. Kies een andere naam of foto.")
                taken.add(name.casefold())
                data[name] = self.info(path, name)
                with Image.open(path) as original:
                    pic = ImageOps.exif_transpose(original)
                    pic.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
                    if "A" in pic.getbands() or "transparency" in pic.info:
                        rgba = pic.convert("RGBA")
                        pic = Image.new("RGB", rgba.size, "white")
                        pic.paste(rgba, mask=rgba.getchannel("A"))
                    pic.convert("RGB").save(Path(tmp) / name, quality=82, optimize=True, progressive=True)
                added.append(name)
            written = []
            try:
                for name in added:
                    target = self.web / name
                    with target.open("xb") as dest, (Path(tmp) / name).open("rb") as src:
                        written.append(target)
                        shutil.copyfileobj(src, dest)
                self.save(data)
            except Exception:
                for target in written:
                    target.unlink(missing_ok=True)
                raise
        return added

    def transfer(self, key, restore=False):
        data = self.items.copy()
        item = self.hidden[key] if restore else data.pop(key)
        name = plain(item["web_name"])
        self.archive.mkdir(parents=True, exist_ok=True)
        web, archived = self.web / name, self.archive / name
        meta = self.archive / (name + ".json")
        if restore:
            if key in data or web.exists():
                raise ValueError(f"{name} staat al in de galerij.")
            data[key] = item
        elif archived.exists() or meta.exists():
            raise ValueError(f"{name} staat al in het archief.")
        src, dst = (archived, web) if restore else (web, archived)
        if not restore:
            with meta.open("x", encoding="utf-8") as f:
                json.dump(item, f, ensure_ascii=False)
        try:
            src.rename(dst)
            try:
                self.save(data)
            except Exception:
                dst.rename(src)
                raise
        except Exception:
            if not restore:
                meta.unlink(missing_ok=True)
            raise
        if restore:
            self.hidden.pop(key)
            meta.unlink(missing_ok=True)
        else:
            self.hidden[name] = item


def label(parent, text="", color=INK, size=10, bold=False, **kw):
    return tk.Label(parent, text=text, bg=parent["bg"], fg=color,
                    font=("Segoe UI",size,"bold" if bold else "normal"), **kw)


def button(parent, text, action, primary=False, fg=INK):
    return tk.Button(parent, text=text, command=action, font=("Segoe UI",10,"bold"),
                     bg=ACCENT if primary else "#34383c", fg=BG if primary else fg,
                     activebackground="#f8cb9a", activeforeground=BG, cursor="hand2",
                     relief="flat", borderwidth=0, padx=13, pady=7)


class Dashboard:
    def __init__(self, root, gallery):
        self.root, self.g = root, gallery
        root.title("Raam Laakkwartier  |  Fotobeheer")
        root.configure(bg=BG)
        root.geometry("920x664")
        root.minsize(800, 570)
        self.archived = False
        self.cache = {}
        head = tk.Frame(root, bg=BG)
        head.pack(fill="x", padx=20, pady=16)
        label(head, "Raam Laakkwartier", size=18, bold=True).pack(side="left")
        button(head, "+  Foto’s toevoegen", self.add, True).pack(side="right")
        button(head, "Bekijk galerij", lambda: webbrowser.open((self.g.base/"index.html").as_uri())).pack(side="right", padx=9)
        self.status = label(root, "Wijzigingen blijven lokaal tot je zelf commit en pusht.", SOFT)
        self.status.pack(side="bottom", fill="x", pady=10)
        panel = tk.Frame(root, bg=PANEL, width=350)
        panel.pack(side="left", fill="y", padx=(20,12))
        panel.pack_propagate(False)
        bar = tk.Frame(panel, bg=PANEL)
        bar.pack(fill="x", padx=10, pady=10)
        self.live = button(bar, "", lambda: self.refresh(False))
        self.live.pack(side="left", expand=True, fill="x")
        self.bin = button(bar, "", lambda: self.refresh(True))
        self.bin.pack(side="left", expand=True, fill="x", padx=(6,0))
        find = tk.Frame(panel, bg=PANEL)
        find.pack(fill="x", padx=10, pady=(0,10))
        label(find, "Zoeken ", SOFT).pack(side="left")
        self.query = tk.StringVar()
        entry = tk.Entry(find, textvariable=self.query, bg=BG, fg=INK, insertbackground=INK,
                         font=("Segoe UI",11), relief="flat")
        entry.pack(side="left", fill="x", expand=True, ipady=5)
        entry.bind("<Escape>",lambda e:self.query.set(""))
        root.bind("<Control-f>",lambda e:entry.focus_set())
        self.query.trace_add("write",lambda *a:self.populate())
        style = ttk.Style()
        style.theme_use("clam")
        style.configure("Treeview", background=PANEL, fieldbackground=PANEL,
                        foreground=INK, rowheight=63, font=("Segoe UI",10),borderwidth=0)
        style.map("Treeview", background=[("selected","#524333")],foreground=[("selected",INK)])
        self.tree = ttk.Treeview(panel, show="tree", selectmode="browse")
        self.tree.column("#0",width=270,minwidth=150)
        scroll = ttk.Scrollbar(panel, orient="vertical", command=self.tree.yview)
        scroll.pack(side="right", fill="y")
        self.tree.configure(yscrollcommand=scroll.set)
        self.tree.pack(fill="both", expand=True)
        self.tree.bind("<<TreeviewSelect>>", lambda e:self.preview())
        right = tk.Frame(root,bg=PANEL)
        right.pack(fill="both",expand=True,padx=(0,20))
        self.name = label(right, size=12, bold=True, wraplength=410)
        self.name.pack(pady=(12,8))
        self.controls = tk.Frame(right,bg=PANEL)
        self.controls.pack(side="bottom", pady=14)
        self.preview_box = tk.Label(right,bg="#0c0e0f",fg=SOFT,font=("Segoe UI",11))
        self.preview_box.pack(fill="both",expand=True,padx=14)
        self.preview_box.bind("<Configure>",lambda e:self.resize())
        self.pending = None
        self.refresh(False)

    def resize(self):
        if self.pending:
            self.root.after_cancel(self.pending)
        self.pending = self.root.after(100,self.draw)

    def refresh(self, archived, key=None):
        self.archived = archived
        self.live.configure(text=f"Galerij   {len(self.g.items)}",fg=INK if archived else BG,bg="#34383c" if archived else ACCENT)
        self.bin.configure(text=f"Archief   {len(self.g.hidden)}",fg=BG if archived else INK,bg=ACCENT if archived else "#34383c")
        self.data = self.g.hidden if archived else self.g.items
        self.query.set("")
        if key and self.tree.exists(key):
            self.tree.selection_set(key)
            self.tree.focus(key)
            self.tree.see(key)

    def image(self, key, size):
        from PIL import Image, ImageTk, ImageOps
        path = (self.g.archive if self.archived else self.g.web) / self.data[key]["web_name"]
        with Image.open(path) as img:
            img.draft("RGB",size)
            pic = ImageOps.exif_transpose(img)
            pic.thumbnail(size,Image.Resampling.LANCZOS)
            return ImageTk.PhotoImage(pic)

    def populate(self):
        self.tree.delete(*self.tree.get_children())
        term = self.query.get().strip().casefold()
        for key in by_date(self.data):
            date = read_date(self.data[key]).strftime("%d-%m-%Y")
            if term not in (key+" "+date).casefold():
                continue
            ck = (self.archived,key)
            if ck not in self.cache:
                try:
                    self.cache[ck] = self.image(key,(56,52))
                except OSError:
                    self.cache[ck] = ""
            title = key if len(key)<29 else key[:16]+"…"+key[-10:]
            self.tree.insert("", "end", iid=key, text="   "+title+"\n   "+date, image=self.cache[ck])
        rows = self.tree.get_children()
        if rows:
            self.tree.selection_set(rows[0])
            self.tree.focus(rows[0])
        else:
            self.preview()

    def selected(self):
        sel = self.tree.selection()
        return sel[0] if sel else None

    def draw(self):
        key = self.selected()
        box = self.preview_box
        box.image = None
        if not key:
            box.configure(image="",text="Geen foto’s gevonden")
            return
        try:
            box.image = self.image(key,(max(20,box.winfo_width()-12), max(20,box.winfo_height()-12)))
            box.configure(image=box.image,text="")
        except OSError:
            box.configure(image="",text="Geen voorbeeld beschikbaar")

    def preview(self):
        key = self.selected()
        for child in self.controls.winfo_children():
            child.destroy()
        self.name.configure(text=key or "")
        self.draw()
        if not key:
            return
        date = read_date(self.data[key]).strftime("%d-%m-%Y")
        if self.archived:
            label(self.controls, date, SOFT).pack(side="left",padx=12)
            button(self.controls,"Terugzetten",lambda:self.transfer(key),True).pack(side="left")
            return
        label(self.controls,"Datum ").grid(row=0,column=0)
        self.date = tk.StringVar(value=date)
        edit = tk.Entry(self.controls,textvariable=self.date,width=11,font=("Segoe UI",11),
                        bg=BG,fg=INK,insertbackground=INK,relief="flat",justify="center")
        edit.grid(row=0,column=1,ipady=6)
        edit.bind("<Return>",lambda e:self.change(key))
        button(self.controls,"Kalender",self.calendar).grid(row=0,column=2,padx=6)
        button(self.controls,"Opslaan",lambda:self.change(key),True).grid(row=0,column=3)
        button(self.controls,"Uit galerij halen",lambda:self.transfer(key),fg="#ffb5a6").grid(row=1,column=0,columnspan=4,pady=(12,0))

    def calendar(self):
        try:
            start = datetime.strptime(self.date.get(),"%d-%m-%Y")
        except ValueError:
            start = datetime.now()
        win = tk.Toplevel(self.root,bg=PANEL)
        win.title("Kies een datum")
        win.transient(self.root)
        win.resizable(False,False)
        win.geometry(f"+{self.root.winfo_rootx()+380}+{self.root.winfo_rooty()+130}")
        win.grab_set()
        win.bind("<Escape>",lambda e:win.destroy())
        def pick(value):
            self.date.set(value.strftime("%d-%m-%Y"))
            win.destroy()
        def render(y,m):
            y, m = y+(m-1)//12, (m-1)%12+1
            if not 1 <= y <= 9999:
                return
            for child in win.winfo_children():
                child.destroy()
            button(win,"‹",lambda:render(y,m-1)).grid(row=0,column=0)
            label(win,f"{MONTHS[m-1]} {y}",bold=True).grid(row=0,column=1,columnspan=5)
            button(win,"›",lambda:render(y,m+1)).grid(row=0,column=6)
            for i,day in enumerate("ma di wo do vr za zo".split()):
                label(win,day,SOFT).grid(row=1,column=i,pady=4)
            for r,week in enumerate(calendar.monthcalendar(y,m),2):
                for i,d in enumerate(week):
                    if d:
                        value = datetime(y,m,d)
                        button(win,str(d),lambda v=value:pick(v),value==start).grid(row=r,column=i,sticky="nsew",padx=1,pady=1)
            button(win,"Vandaag",lambda:pick(datetime.now())).grid(row=8,column=0,columnspan=7,pady=6)
        render(start.year,start.month)

    def change(self,key):
        self.g.change_date(key,self.date.get())
        self.refresh(False,key)
        self.status.configure(text=f"Datum opgeslagen voor {key}. De volgorde is bijgewerkt.")

    def add(self):
        files = filedialog.askopenfilenames(title="Foto’s toevoegen",filetypes=[("Foto’s","*.jpg *.jpeg *.png *.webp *.gif")])
        if files:
            added = self.g.add([Path(f) for f in files])
            self.cache.clear()
            self.refresh(False,added[0])
            self.status.configure(text=f"Toegevoegd aan de galerij: {len(added)}. Controleer de datum.")

    def transfer(self,key):
        restore = self.archived
        if not restore and not messagebox.askyesno("Uit galerij halen",f"{key} naar het lokale archief verplaatsen?\nJe kunt de foto later terugzetten.",parent=self.root):
            return
        rows = list(self.tree.get_children())
        pos = rows.index(key)
        rows.remove(key)
        self.g.transfer(key,restore)
        self.cache.clear()
        self.refresh(False,key if restore else (rows[min(pos,len(rows)-1)] if rows else None))
        self.status.configure(text=key+(" is teruggezet." if restore else " staat nu in het lokale archief."))


if __name__ == "__main__":
    root = tk.Tk()
    root.withdraw()
    root.report_callback_exception = lambda typ, err, tb: messagebox.showerror("Fotobeheer",str(err),parent=root)
    try:
        Dashboard(root,Gallery())
    except Exception as exc:
        messagebox.showerror("Raam Laakkwartier",f"Kan het dashboard niet openen.\n\n{exc}")
        root.destroy()
    else:
        root.deiconify()
        root.mainloop()
