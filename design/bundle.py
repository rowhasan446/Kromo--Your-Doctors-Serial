"""Packs the mockup into one shareable file: python bundle.py"""
import base64, re
read = lambda p: open(p, encoding="utf8").read()
css = re.sub(r"url\((fonts/[\w-]+\.woff2)\)", lambda m: "url(data:font/woff2;base64," + base64.b64encode(open(m[1], "rb").read()).decode() + ")", read("kromo.css"))
html = read("index.html").replace('<link rel="stylesheet" href="kromo.css">', "<style>" + css + "</style>").replace('<script src="kromo.js"></script>', "<script>" + read("kromo.js") + "</script>")
open("kromo-screens.html", "w", encoding="utf8").write(html)
