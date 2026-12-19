"""Render each final MusicXML vocal score into a printable, self-contained SVG."""
import subprocess
from pathlib import Path
import sys
import verovio

root = Path(__file__).resolve().parents[2]
album = root / "outputs/2026-12-12"
ids = sys.argv[1:] or [p.name for p in sorted(album.glob("[0-9][0-9]"))]
subprocess.run(["node", "--experimental-strip-types", "scripts/december-songs/native.mjs",
                "notation", *ids], cwd=root, check=True)
for track in ids:
    folder = album / track
    engraver = verovio.toolkit()
    engraver.setOptions({"pageWidth": 2100, "pageHeight": 6000, "adjustPageHeight": True,
                         "scale": 45, "header": "none", "footer": "none", "svgViewBox": True,
                         "breaks": "auto"})
    assert engraver.loadFile(str(folder / "vocal.musicxml")), folder
    assert engraver.getPageCount() == 1, folder
    svg = engraver.renderToSVG(1)
    assert "class=\"note\"" in svg and "class=\"verse\"" in svg, folder
    (folder / "带词五线谱.svg").write_text(svg, encoding="utf8")
