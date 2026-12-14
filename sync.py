import json,re,urllib.request,pathlib
root=pathlib.Path(__file__).resolve().parent
def parse(text,source):
    out=[]; meta=None; extra=[]
    for line in text.splitlines():
        line=line.strip()
        if line.startswith('#EXTINF:'):
            meta=line; extra=[]
        elif meta and line.startswith('#'):
            extra.append(line)
        elif meta and line:
            parts=re.split(r',(?=(?:[^"]*"[^"]*")*[^"]*$)',meta,maxsplit=1)
            name=parts[-1].strip()
            attrs=dict(re.findall(r'([\w-]+)="([^"]*)"',parts[0]))
            key=json.dumps([source,attrs.get('tvg-id',''),name,attrs.get('group-title','')],ensure_ascii=False,separators=(',',':'))
            out.append(dict(key=key,source=source,name=name,group=attrs.get('group-title',''),meta=meta,url=line,extra=extra))
            meta=None
    return out
def main():
    config=json.loads((root/'config.json').read_text())
    cache=root/'catalog.json'
    old=json.loads(cache.read_text()) if cache.exists() else []
    catalog=[]
    for s in config['sources']:
        try:
            req=urllib.request.Request(s['url'],headers={'User-Agent':'IPTV Editor/1.0'})
            with urllib.request.urlopen(req,timeout=40) as r:
                data=r.read(20000001)
            if len(data)>20000000: raise ValueError('source too large')
            channels=parse(data.decode('utf-8-sig'),s['id'])
            if not channels: raise ValueError('empty source')
            catalog.extend(channels)
        except Exception as e:
            print(s['name'],e)
            catalog.extend(c for c in old if c['source']==s['id'])
    cache.write_text(json.dumps(catalog,ensure_ascii=False))
    index={c['key']:c for c in catalog}
    lines=['#EXTM3U']; seen=set()
    for group in config['groups']:
        for item in config['selected']:
            if item['group']!=group: continue
            c=index.get(item['key'])
            if not c or c['url'] in seen: continue
            seen.add(c['url'])
            meta=re.split(r',(?=(?:[^"]*"[^"]*")*[^"]*$)',c['meta'],maxsplit=1)[0]
            meta=re.sub(r'\s+group-title="[^"]*"','',meta)
            safe=group.replace('"',"'").replace('\n',' ')
            name=item.get('name',c['name']).replace('\n',' ').replace('\r',' ')
            lines.extend([meta+' group-title="'+safe+'",'+name,*c['extra'],c['url']])
    (root/'playlist.m3u').write_text('\n'.join(lines)+'\n')
if __name__=='__main__': main()
