import sys, os, re, glob
from pathlib import Path
out = Path(sys.argv[1])
res = []
for p in sorted(out.glob('*')):
    if p.suffix.lower() not in ('.docx', '.html'): continue
    txt = ''
    try:
        if p.suffix.lower() == '.docx':
            from docx import Document
            d = Document(str(p))
            parts = []
            for para in d.paragraphs:
                t = para.text.strip()
                if t: parts.append(t)
            for tb in d.tables:
                for row in tb.rows:
                    cells = [c.text.strip().replace('\n',' ') for c in row.cells]
                    if any(cells): parts.append(' | '.join(cells))
            txt = '\n'.join(parts)
        else:
            from lxml import html as LH
            doc = LH.fromstring(p.read_bytes())
            for bad in doc.xpath('//script|//style'):
                bad.getparent().remove(bad)
            txt = '\n'.join(x.strip() for x in doc.text_content().split('\n') if x.strip())
    except Exception as e:
        txt = 'EXTRACT_ERROR: ' + repr(e)
    tp = p.with_suffix(p.suffix + '.txt')
    tp.write_text(txt, encoding='utf-8')
    res.append((p.name, p.suffix, len(txt)))
for r in res: print(r)
