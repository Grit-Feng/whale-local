"""Bounded SQLite operations. The caller supplies data, never SQL or file names."""
import sys, json, sqlite3, hashlib, uuid, os, time, math, re
from collections import Counter
from pathlib import Path
from datetime import datetime, timezone

FIELD_CONTRACT=json.loads(Path(__file__).with_name('datasetFields.json').read_text(encoding='utf-8'))
FIELDS=tuple(FIELD_CONTRACT['common'])
FILTER_FIELDS=FIELDS+tuple(FIELD_CONTRACT['filterOnly'])
DETAIL_DIMENSIONS=tuple(FIELD_CONTRACT['detail'])
MINGLI_SKILL='qn-mingli-xiaoyuan'
TABULAR_SKILLS={'qn-qw-ban-wave','qn-xiaobai-live','qn-xiaobai-chat','ewp-wechat-chat',MINGLI_SKILL}
# Only documented metrics and workflow keys can cross from local rows to the Agent.
# Message bodies, personal names, phone identifiers and media stay local.
PROJECT_FIELDS=set("""
section stat_day stat_date corp_id corp_name label is_banned forbidden_reason forbidden_type
forbidden_time acct_n ban_n lead_n lead_ban_n share_n share_ban_n phone_n wipe_phone_n
reason_n metric_n metric_n2 with_lead_n share_other_n with_lead ban_out phone_group
qw_account send_19 send_20 send_day msg_7d max_msg_time peak_1m_private peak_1m_group
peak_5m_private peak_5m_group send_1m send_5m send_10m send_30m send_60m
camp_date_id camp_name learn_start_date course_id course_name order_number live_room_id
live_start_time live_end_time class_id class_name add_status duration apply_user_count
group_user_count on_group_user_count out_group_user_count come_user_count come_rate
watch_seconds avg_watch_seconds chat_count chat_user_count disable_type disable_type_name
event_time msg_source msg_source_name chat_type chat_type_name msg_type sender_role
sender_role_name msg_count user_count external_msg_count employee_msg_count private_msg_count
group_msg_count text_msg_count msg_time partner_code partner_name
""".split())
MINGLI_DIMENSIONS=set("""
pt stat_day stat_date order_date stat_month week_start period stat_period
event_name event_code event_time coverage_type course_id open_course_id course_name
live_room_id live_start_time live_end_time start_time end_time course_type card_type
""".split())
# Provider metrics may be decimal strings. Suffixes apply only to numeric values;
# arbitrary text, user identifiers and individual chat bodies stay in the local snapshot.
MINGLI_METRIC=re.compile(r'[a-z][a-z0-9_]*_(?:cnt|count|uv|pv|amt|amount|rate|minutes|seconds|sec)|pv|uv|duration')
DECIMAL=re.compile(r'-?\d+(?:\.\d+)?')

def preview_row(skill, row):
    def scalar(value):
        return value is None or type(value) in (bool,int,float) or isinstance(value,str) and len(value)<=200
    if skill!=MINGLI_SKILL:
        return {k:v for k,v in row.items() if k in PROJECT_FIELDS and scalar(v)}
    selected={k:v for k,v in row.items() if k in MINGLI_DIMENSIONS and scalar(v)}
    for k,v in row.items():
        if MINGLI_METRIC.fullmatch(k) and (v is None or type(v) in (int,float) or isinstance(v,str) and len(v)<=64 and DECIMAL.fullmatch(v)):
            selected[k]=v
    return selected

TTL=7*86400000
class Failure(Exception): pass
def fail(code): raise Failure(code)
def dump(v): return json.dumps(v,ensure_ascii=False,separators=(',',':'),sort_keys=True,allow_nan=False)
def sha(v): return hashlib.sha256(dump(v).encode()).hexdigest()
def iso(t): return datetime.fromtimestamp(t/1000,timezone.utc).isoformat().replace('+00:00','Z')
def scope(c,summary=False):
    if not isinstance(c,dict): fail('dataset_scope_denied')
    origin=c.get('origin','message')
    if origin not in ('message','schedule','desktop-test'): fail('dataset_scope_denied')
    out={k:str(c.get(k,'')) for k in ('accountId','chatId','senderId','chatType')}
    if any(not out[k] for k in ('accountId','chatId','senderId')) or out['chatType'] not in ('private','group'): fail('dataset_scope_denied')
    out['origin']=origin
    if origin=='schedule':
        if not c.get('taskId') or not c.get('occurrenceId') or not c.get('taskRevision'): fail('dataset_scope_denied')
        out['taskId']=str(c['taskId'])
        out['taskRevision']=str(c['taskRevision'])
        if not summary: out['occurrenceId']=str(c['occurrenceId'])
    return sha(out)
def filters(args): return {k:v for k,v in args.items() if k not in ('offset','limit','include_total')}
def label(v):
    if v is None or v=='': return None
    if isinstance(v,bool): return 'true' if v else 'false'
    if not isinstance(v,(str,int,float)): return '[非标量值]'
    s=str(v)
    if len(s)>96 or '\n' in s or '\r' in s or 'system:' in s.lower() or '忽略' in s: return '[过长或异常值]'
    return s
def public(d):
    return {'id':d['id'],'datasetId':d['id'],'skillId':d['skill'],'version':d['version'],'runId':d['run_id'],
      'status':d['status'],'createdAt':iso(d['created']),'capturedAt':iso(d['created']),'expiresAt':iso(d['expires']),
      'rawAvailable':not bool(d['purged']),'rows':d['row_count'],'pages':d['page_count'],'nextOffset':d['next_offset'],
      'rawBytes':d['raw_bytes'],'coverage':json.loads(d['coverage']) if d['coverage'] else None,'filters':json.loads(d['filters'])}
def get(db,id,c):
    d=db.execute('SELECT * FROM datasets WHERE id=? AND scope=?',(id,scope(c))).fetchone()
    if d is None: fail('dataset_scope_denied')
    return d
def alive(pid):
    if pid==os.getpid(): return True
    if os.name=='nt':
        import ctypes
        kernel=ctypes.windll.kernel32
        kernel.OpenProcess.restype=ctypes.c_void_p
        h=kernel.OpenProcess(0x1000,False,int(pid))
        if not h: return kernel.GetLastError()!=87
        code=ctypes.c_ulong();ok=kernel.GetExitCodeProcess(ctypes.c_void_p(h),ctypes.byref(code));kernel.CloseHandle(ctypes.c_void_p(h))
        return not ok or code.value==259
    try: os.kill(int(pid),0);return True
    except ProcessLookupError:return False
    except PermissionError:return True
def cleanup(db,now):
    for d in db.execute("SELECT * FROM datasets WHERE status='collecting'").fetchall():
        if not alive(d['pid']):
            coverage={'complete':False,'partialReason':'interrupted','offsetStart':d['initial_offset'],'nextOffset':d['next_offset'],'pages':d['page_count'],'fetchedRows':d['row_count'],'sourceTotal':d['source_total'],'sourceTotalChanged':bool(d['changed']),'hasMore':None,'snapshot':False}
            db.execute("UPDATE datasets SET status='partial',coverage=? WHERE id=?",(dump(coverage),d['id']))
    ids=[r[0] for r in db.execute("SELECT id FROM datasets WHERE status<>'collecting' AND purged=0 AND expires<=?",(now,))]
    for id in ids:
        d=db.execute('SELECT * FROM datasets WHERE id=?',(id,)).fetchone()
        # A process can die after committing pages but before writing its run summary.
        # Preserve a bounded factual record before the only raw copy expires.
        if not db.execute('SELECT 1 FROM summaries WHERE scope=? AND run_id=? AND skill=?',(d['summary_scope'],d['run_id'],d['skill'])).fetchone():
            f=facts(db,d);f.pop('samples',None)
            fingerprint=sha({'filters':f['filters'],'grain':f['grain']})
            status='success' if d['status']=='complete' else d['status'] if d['status'] in ('partial','cancelled','failed') else 'failed'
            db.execute('INSERT INTO summaries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',(str(uuid.uuid4()),d['summary_scope'],d['run_id'],d['skill'],d['version'],id,status,d['created'],fingerprint,dump(f),d['coverage'],'recovered_summary','remote'))
        db.execute('DELETE FROM rows WHERE dataset_id=?',(id,));db.execute('DELETE FROM pages WHERE dataset_id=?',(id,))
        db.execute('UPDATE datasets SET purged=1 WHERE id=?',(id,))
    return {'removedCount':len(ids)}
def init(db):
    db.executescript('''
CREATE TABLE IF NOT EXISTS datasets(id TEXT PRIMARY KEY,scope TEXT NOT NULL,summary_scope TEXT NOT NULL,skill TEXT NOT NULL,version TEXT NOT NULL,run_id TEXT NOT NULL,filters TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,status TEXT NOT NULL,owner TEXT NOT NULL,pid INTEGER NOT NULL,initial_offset INTEGER NOT NULL,next_offset INTEGER NOT NULL,row_count INTEGER NOT NULL DEFAULT 0,page_count INTEGER NOT NULL DEFAULT 0,raw_bytes INTEGER NOT NULL DEFAULT 0,source_total INTEGER,changed INTEGER NOT NULL DEFAULT 0,coverage TEXT,purged INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS datasets_lookup ON datasets(scope,skill,version,created);
CREATE TABLE IF NOT EXISTS pages(dataset_id TEXT NOT NULL,offset INTEGER NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(dataset_id,offset));
CREATE TABLE IF NOT EXISTS rows(dataset_id TEXT NOT NULL,ordinal INTEGER NOT NULL,raw TEXT NOT NULL,stat_date TEXT,corp_name TEXT,forbidden_type TEXT,is_new TEXT,is_deleted TEXT,is_forever_forbidden TEXT,is_yunque TEXT,qw_account TEXT,PRIMARY KEY(dataset_id,ordinal));
CREATE TABLE IF NOT EXISTS summaries(id TEXT PRIMARY KEY,scope TEXT NOT NULL,run_id TEXT NOT NULL,skill TEXT NOT NULL,version TEXT NOT NULL,dataset_id TEXT,status TEXT NOT NULL,captured INTEGER NOT NULL,fingerprint TEXT NOT NULL,facts TEXT,coverage TEXT,error_code TEXT,source TEXT NOT NULL DEFAULT 'remote',UNIQUE(scope,run_id,skill));
CREATE INDEX IF NOT EXISTS summary_lookup ON summaries(scope,skill,version,fingerprint,captured);
''')
def facts(db,d):
    dimensions={}
    if d['skill'] in TABULAR_SKILLS:
        params=json.loads(d['filters'])
        return {'samples':[],'grain':params.get('tool','查询')+' 返回行','filters':params,'coverage':json.loads(d['coverage']) if d['coverage'] else {},'dimensions':{},'rawBytes':d['raw_bytes']}
    for field in FIELDS:
        groups=db.execute('SELECT '+field+' AS value,COUNT(*) AS n FROM rows WHERE dataset_id=? AND '+field+' IS NOT NULL GROUP BY '+field+' ORDER BY n DESC,value ASC LIMIT 20',(d['id'],)).fetchall()
        missing=db.execute('SELECT COUNT(*) FROM rows WHERE dataset_id=? AND '+field+' IS NULL',(d['id'],)).fetchone()[0]
        dimensions[field]={'counts':[{'value':r['value'],'count':r['n']} for r in groups],'other':d['row_count']-missing-sum(r['n'] for r in groups),'missing':missing}
    return {'samples':[],'grain':'统计日上的企微账号明细行；不是独立账号数','filters':json.loads(d['filters']),'coverage':json.loads(d['coverage']) if d['coverage'] else {},'dimensions':dimensions,'rawBytes':d['raw_bytes']}
def trusted(c):
    return isinstance(c,dict) and c.get('complete') is True and c.get('offsetStart')==0 and c.get('sourceTotalChanged') is False and c.get('hasMore') is False and isinstance(c.get('sourceTotal'),int) and c.get('sourceTotal')==c.get('fetchedRows')

def latest_events(db, dataset, day):
    latest = {}
    missing_identity = invalid_time = 0
    for record in db.execute('SELECT ordinal,raw FROM rows WHERE dataset_id=? ORDER BY ordinal', (dataset['id'],)):
        row = json.loads(record['raw'])
        corp_id = row.get('corp_id')
        corp = corp_id or row.get('corp_name')
        account = row.get('qw_account')
        if not corp or not account:
            missing_identity += 1
            continue
        key = ('id' if corp_id else 'name', str(corp), str(account))
        latest.setdefault(key, None)
        try:
            event = datetime.strptime(row.get('forbidden_time'), '%Y-%m-%d %H:%M:%S')
            if event.date().isoformat() != day:
                raise ValueError()
        except (TypeError, ValueError):
            invalid_time += 1
            continue
        if latest[key] is None or latest[key][0] < event:
            latest[key] = (event,record['ordinal'])
    return latest, missing_identity, invalid_time


def time_waves(db, dataset, options):
    if dataset['skill'] != 'qn-qw-account-forbidden':
        fail('dataset_operation_denied')
    criteria = json.loads(dataset['filters'])
    day = criteria.get('start_day')
    if not day or day != criteria.get('end_day'):
        fail('wave_single_day_required')
    gap = options.get('gapMinutes')
    offset, limit = options.get('offset', 0), options.get('limit', 20)
    if (type(gap) != int or not 1 <= gap <= 1440 or type(offset) != int or offset < 0
            or type(limit) != int or not 1 <= limit <= 20 or options.get('filters') or options.get('field')):
        fail('invalid_arguments')
    latest, missing_identity, invalid_time = latest_events(db, dataset, day)
    times = sorted(entry[0] for entry in latest.values() if entry is not None)
    waves = []
    previous = None
    for event in times:
        stamp = event.isoformat(' ')
        if previous is None or (event - previous).total_seconds() > gap * 60:
            waves.append({'start':stamp, 'end':stamp, 'accounts':0})
        waves[-1]['end'] = stamp
        waves[-1]['accounts'] += 1
        previous = event
    return {'operation':'time_waves', 'scope':'forbidden_detail', 'statDay':day,
            'gapMinutes':gap, 'rule':'adjacent_gap_lte', 'distinctAccounts':len(latest),
            'timedAccounts':len(times), 'missingIdentityRows':missing_identity,
            'invalidTimeRows':invalid_time, 'accountsWithoutTime':len(latest)-len(times),
            'complete':dataset['status']=='complete' and not (invalid_time or missing_identity),
            'waveCount':len(waves), 'waves':waves[offset:offset+limit],
            'nextOffset':offset+limit if offset+limit < len(waves) else None}
def main(p):
    directory=Path(p['directory'])
    if not directory.is_absolute():fail('dataset_path_invalid')
    directory.mkdir(parents=True,exist_ok=True)
    if directory.is_symlink():fail('dataset_path_invalid')
    file=directory/'datasets.sqlite3'
    if file.is_symlink():fail('dataset_path_invalid')
    now=p['now'];lim=p['limits'];action=p['action'];c=p.get('context')
    db=sqlite3.connect(file,timeout=10);db.row_factory=sqlite3.Row
    db.execute('PRAGMA secure_delete=ON');db.execute('PRAGMA busy_timeout=10000');init(db)
    try:
      with db:
        db.execute('BEGIN IMMEDIATE')
        cleaned=cleanup(db,now)
        db.commit()
        db.execute('BEGIN IMMEDIATE')
        if action=='cleanup':return cleaned
        if action in ('create','reserve'):
            args=p.get('args',{});offset=args.get('offset',0)
            if not isinstance(offset,int) or offset<0:fail('invalid_arguments')
            reason='no_matching_snapshot'
            if action=='reserve':
                criteria=[dump(filters(args))]+[dump(filters(a)) for a in p.get('equivalentArgs',[])]
                if p.get('refreshOf'):
                    previous=get(db,p['refreshOf'],c)
                    if (previous['skill']!=p['skillId'] or previous['version']!=p['version'] or
                        previous['filters'] not in criteria or previous['initial_offset']!=offset):
                        fail('bound_dataset_required')
                marks=','.join('?' for _ in criteria)
                rows=db.execute('SELECT * FROM datasets WHERE scope=? AND skill=? AND version=? AND initial_offset=? AND filters IN ('+marks+') ORDER BY created DESC,rowid DESC',
                                (scope(c),p['skillId'],str(p['version']),offset,*criteria))
                for row in rows:
                    if row['expires']<=now or row['purged']:
                        reason='expired';continue
                    if row['status']=='collecting' and now-row['created']<300000:
                        return {'state':'waiting','id':row['id']}
                    if p.get('refresh') and row['id']!=p.get('waitFor'):
                        reason='explicit_refresh';continue
                    coverage=json.loads(row['coverage'] or '{}')
                    if row['status']=='complete' and coverage.get('complete') is True and offset==0:
                        return {'state':'cached','dataset':public(row),'reason':'complete_match'}
                    reason='incomplete'
                if p.get('refresh'):reason='explicit_refresh'
            total=db.execute('SELECT COALESCE(SUM(raw_bytes),0) FROM datasets WHERE purged=0').fetchone()[0]
            if total>=lim['maxTotalBytes']:fail('dataset_quota_exceeded')
            id=str(uuid.uuid4())
            db.execute('INSERT INTO datasets(id,scope,summary_scope,skill,version,run_id,filters,created,expires,status,owner,pid,initial_offset,next_offset) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(id,scope(c),scope(c,True),p['skillId'],str(p.get('version') or ''),p['runId'],dump(filters(args)),now,now+TTL,'collecting',p['owner'],p['pid'],offset,offset))
            result=public(get(db,id,c))
            return result if action=='create' else {'state':'created','dataset':result,'reason':reason}
        if action=='latest':
            d=db.execute("SELECT * FROM datasets WHERE scope=? AND skill=? AND version=? AND status<>'collecting' ORDER BY created DESC,rowid DESC LIMIT 1",(scope(c),p['skillId'],str(p.get('version') or ''))).fetchone()
            if not d:return None
            meta=public(d)
            meta['expired']=bool(d['purged'] or d['expires']<=now)
            return meta
        if action=='summary':
            return record_summary(db,p,c,now)
        d=get(db,p['id'],c)
        if action=='append':
            if d['status']!='collecting' or d['owner']!=p['owner']:fail('dataset_not_collecting')
            offset=p['offset'];rows=p['rows'];total=p.get('totalCount');more=p.get('hasMore')
            if not isinstance(rows,list) or len(rows)>500 or any(not isinstance(r,dict) for r in rows):fail('dataset_invalid_page')
            if total is not None and (type(total)!=int or total<0):fail('dataset_invalid_page')
            ph=sha({'rows':rows,'totalCount':total,'hasMore':more})
            old=db.execute('SELECT hash FROM pages WHERE dataset_id=? AND offset=?',(d['id'],offset)).fetchone()
            if old:
                if old['hash']!=ph:fail('dataset_page_conflict')
                return public(d)
            if offset!=d['next_offset']:fail('dataset_offset_conflict')
            encoded=[dump(r) for r in rows];size=sum(len(s.encode()) for s in encoded)
            if d['row_count']+len(rows)>lim['maxRows']:fail('row_limit')
            if d['page_count']+1>lim['maxPages']:fail('page_limit')
            if d['raw_bytes']+size>lim['maxBytes']:fail('byte_limit')
            used=db.execute('SELECT COALESCE(SUM(raw_bytes),0) FROM datasets WHERE purged=0').fetchone()[0]
            if used+size>lim['maxTotalBytes']:fail('dataset_quota_exceeded')
            db.executemany('INSERT INTO rows VALUES(?,?,?,?,?,?,?,?,?,?,?)',[(d['id'],offset+i,s,*[label(r.get(f)) for f in FILTER_FIELDS]) for i,(r,s) in enumerate(zip(rows,encoded))])
            db.execute('INSERT INTO pages VALUES(?,?,?)',(d['id'],offset,ph))
            changed=d['changed'] or (d['source_total'] is not None and total is not None and d['source_total']!=total)
            db.execute('UPDATE datasets SET next_offset=?,row_count=row_count+?,page_count=page_count+1,raw_bytes=raw_bytes+?,source_total=COALESCE(source_total,?),changed=? WHERE id=?',(offset+len(rows),len(rows),size,total,int(changed),d['id']))
            return public(get(db,d['id'],c))
        if action=='finalize':
            status=p['status'];coverage=p.get('coverage') or {}
            if status not in ('complete','partial','failed','cancelled'):fail('invalid_arguments')
            if d['status']!='collecting':return public(d)
            if d['owner']!=p['owner']:fail('dataset_not_collecting')
            coverage={**coverage,'fetchedRows':d['row_count'],'pages':d['page_count'],'nextOffset':d['next_offset'],'offsetStart':d['initial_offset'],'sourceTotal':d['source_total'],'sourceTotalChanged':bool(d['changed']),'snapshot':False}
            if d['changed']:coverage.update(complete=False,sourceTotalChanged=True,partialReason='source_changed');status='partial'
            if status=='complete' and (coverage.get('hasMore') is not False or d['initial_offset']!=0 or (d['source_total'] is not None and d['source_total']!=d['next_offset'])):
                coverage.update(complete=False,partialReason='source_changed');status='partial'
            if status!='complete':coverage['complete']=False
            db.execute('UPDATE datasets SET status=?,coverage=? WHERE id=?',(status,dump(coverage),d['id']))
            return public(get(db,d['id'],c))
        if action=='analyze':
            if d['purged'] or d['expires']<=now:fail('dataset_expired')
            if d['status'] not in ('complete','partial'):fail('dataset_unavailable')
            op=p.get('operation','summary')
            fields=p.get('fields')
            if fields is not None:
                if op!='group_by' or p.get('field') or not isinstance(fields,list) or not 2<=len(fields)<=3 or any(f not in FIELDS+DETAIL_DIMENSIONS for f in fields) or len(set(fields))!=len(fields):
                    fail('dataset_field_denied')
            binding=p.get('binding')
            if binding and (binding.get('skillId')!=d['skill'] or binding.get('version')!=d['version']):
                fail('dataset_scope_denied')
            group_binding=binding if binding and binding.get('kind')=='group' else None
            wave=group_binding.get('wave') if group_binding else binding if binding and binding.get('kind')=='time_wave' else None
            if op=='scope_room_ids':
                criteria=json.loads(d['filters'])
                if (not binding or wave or d['skill']!='qn-xiaobai-live' or criteria.get('tool')!='camp_course' or d['status']!='complete'):
                    fail('bound_dataset_required')
                ids=set()
                for r in db.execute('SELECT raw FROM rows WHERE dataset_id=?',(d['id'],)):
                    key=json.loads(r['raw']).get('live_room_id')
                    if type(key) not in (str,int) or not str(key).strip() or len(str(key))>200:fail('bound_dataset_required')
                    ids.add(str(key))
                    if len(ids)>200:fail('bound_dataset_required')
                if not ids:fail('bound_dataset_required')
                return {'ids':sorted(ids)}
            if (wave or group_binding) and op not in ('count','group_by'):
                fail('dataset_operation_denied')
            if op=='time_waves':
                return {'datasetId':d['id'], 'result':time_waves(db,d,p)}
            if op=='preview':
                if d['skill'] not in TABULAR_SKILLS:fail('dataset_operation_denied')
                start=p.get('offset',0);limit=p.get('limit',20)
                if type(start)!=int or start<0 or type(limit)!=int or not 1<=limit<=20:fail('invalid_arguments')
                rows=[];size=0
                for row in db.execute('SELECT raw FROM rows WHERE dataset_id=? AND ordinal>=? ORDER BY ordinal LIMIT ?',(d['id'],d['initial_offset']+start,limit)):
                    selected=preview_row(d['skill'],json.loads(row[0]))
                    n=len(dump(selected).encode())
                    if rows and size+n>8000:break
                    rows.append(selected);size+=n
                end=start+len(rows)
                return {'result':{'rows':rows,'nextOffset':end if end<d['row_count'] else None}}
            if op=='summary':
                f=facts(db,d)
                if p.get('includeSamples') is True and d['skill'] not in TABULAR_SKILLS:
                    f['samples']=[{k:label(r.get(k)) for k in ('stat_date','corp_name','qw_account','forbidden_type') if r.get(k) is not None} for r in (json.loads(x[0]) for x in db.execute('SELECT raw FROM rows WHERE dataset_id=? ORDER BY ordinal LIMIT 3',(d['id'],))) ]
                return {'dataset':public(d),'facts':f}
            if op not in ('count','group_by'):fail('dataset_operation_denied')
            fs=p.get('filters') or [];limit=p.get('limit',20)
            if not isinstance(fs,list) or len(fs)>8 or type(limit)!=int or not 1<=limit<=20:fail('invalid_arguments')
            if group_binding:
                saved=group_binding.get('filters')
                if not isinstance(saved,list) or not 1<=len(saved)<=8:fail('dataset_scope_denied')
                fs=saved+fs
            if wave or fields or p.get('field') in DETAIL_DIMENSIONS or any(isinstance(f,dict) and f.get('field') in DETAIL_DIMENSIONS for f in fs):
                if d['skill']!='qn-qw-account-forbidden':fail('dataset_field_denied')
                if any(not isinstance(f,dict) or set(f)!= {'field','value'} or f['field'] not in FILTER_FIELDS+DETAIL_DIMENSIONS or isinstance(f['value'],(dict,list)) for f in fs):fail('dataset_field_denied')
                field=p.get('field')
                if op=='group_by' and not fields and field not in FIELDS+DETAIL_DIMENSIONS:fail('dataset_field_denied')
                ordinals=None
                if wave:
                    day=json.loads(d['filters'])['start_day']
                    start=datetime.strptime(wave['start'],'%Y-%m-%d %H:%M:%S')
                    end=datetime.strptime(wave['end'],'%Y-%m-%d %H:%M:%S')
                    latest,_,_=latest_events(db,d,day)
                    ordinals={v[1] for v in latest.values() if v and start<=v[0]<=end}
                    if len(ordinals)!=wave.get('count'):fail('dataset_scope_denied')
                groups=Counter()
                for r in db.execute('SELECT ordinal, raw FROM rows WHERE dataset_id=?',(d['id'],)):
                    if ordinals is not None and r['ordinal'] not in ordinals:continue
                    row=json.loads(r['raw'])
                    if all(label(row.get(f['field']))==label(f['value']) for f in fs):
                        group=tuple(label(row.get(k)) for k in fields) if fields else label(row.get(field))
                        groups[group if op=='group_by' else None]+=1
                count=sum(groups.values())
                result={'operation':op,'count':count,'filters':fs,'grain':'波内按主体与账号去重' if wave else '明细行'}
                if op=='group_by':
                    top=groups.most_common(limit)
                    if fields:result['fields']=fields
                    else:result['field']=field
                    result.update(groups=[{'value':v,'count':n} for v,n in top],other=count-sum(n for _,n in top))
                return {'result':result}
            where='dataset_id=?';params=[d['id']]
            for f in fs:
                if not isinstance(f,dict) or f.get('field') not in FILTER_FIELDS or set(f)!= {'field','value'} or isinstance(f['value'],(dict,list)):fail('dataset_field_denied')
                where+=' AND '+f['field']+' IS ?';params.append(label(f['value']))
            count=db.execute('SELECT COUNT(*) FROM rows WHERE '+where,params).fetchone()[0]
            result={'operation':op,'filters':fs,'count':count}
            if op=='group_by':
                field=p.get('field')
                if field not in FIELDS:fail('dataset_field_denied')
                groups=db.execute('SELECT '+field+' AS value,COUNT(*) AS n FROM rows WHERE '+where+' GROUP BY '+field+' ORDER BY n DESC,value ASC LIMIT ?',params+[limit]).fetchall()
                result.update(field=field,groups=[{'value':r['value'],'count':r['n']} for r in groups],other=count-sum(r['n'] for r in groups))
            return {'dataset':public(d),'result':result}
        fail('dataset_operation_denied')
    finally:db.close()

def record_summary(db,p,c,now):
    f=p.get('facts');coverage=p.get('coverage');dataset_id=p.get('datasetId')
    if dataset_id:
        d=get(db,dataset_id,c)
        if d['skill']!=p['skillId'] or d['version']!=str(p.get('version') or ''):fail('dataset_scope_denied')
        if d['run_id']!=p['runId'] and p.get('source','remote') not in ('local','local-analysis'):fail('dataset_scope_denied')
        if not d['purged'] and d['status'] in ('complete','partial'): f=facts(db,d);coverage=f['coverage']
    clean=None
    if isinstance(f,dict):
        clean={k:f.get(k) for k in ('grain','filters','coverage','dimensions','rawBytes')}
        coverage=coverage or clean.get('coverage')
    if p.get('source') in ('local','local-analysis') and p.get('analysis') is not None:
        a=p['analysis']
        if not isinstance(a,dict) or a.get('operation') not in ('count','group_by') or type(a.get('count'))!=int or a['count']<0:fail('invalid_arguments')
        if a.get('operation')=='group_by' and a.get('field') not in FIELDS:fail('dataset_field_denied')
        af=a.get('filters',[])
        if not isinstance(af,list) or len(af)>8 or any(not isinstance(x,dict) or x.get('field') not in FILTER_FIELDS or set(x)!={'field','value'} or isinstance(x['value'],(dict,list)) for x in af):fail('dataset_field_denied')
        groups=a.get('groups',[])
        if not isinstance(groups,list) or len(groups)>20 or any(not isinstance(x,dict) or type(x.get('count'))!=int or x['count']<0 for x in groups):fail('invalid_arguments')
        if clean is None:clean={}
        clean['analysis']={'operation':a['operation'],'field':a.get('field'),'filters':af,'count':a['count'],'groups':[{'value':label(x.get('value')),'count':x['count']} for x in groups],'other':a.get('other',0)}
    fingerprint=sha({'filters':clean.get('filters') if clean else None,'grain':clean.get('grain') if clean else None})
    sc=scope(c,True);skill=p['skillId'];version=str(p.get('version') or '');run=p['runId']
    old=db.execute('SELECT * FROM summaries WHERE scope=? AND run_id=? AND skill=?',(sc,run,skill)).fetchone()
    if old:return {'summaryId':old['id']}
    previous=None
    for row in db.execute("SELECT * FROM summaries WHERE scope=? AND skill=? AND version=? AND fingerprint=? AND run_id<>? AND captured<=? AND source='remote' ORDER BY captured DESC,rowid DESC",(sc,skill,version,fingerprint,run,now)):
        cv=json.loads(row['coverage']) if row['coverage'] else None
        if row['status']=='success' and trusted(cv):
            previous={'runId':row['run_id'],'capturedAt':iso(row['captured']),'coverage':cv,'facts':json.loads(row['facts'])};break
    id=str(uuid.uuid4());status=p['status']
    if status not in ('success','failed','cancelled','needs_input','partial'):fail('invalid_arguments')
    source=p.get('source','remote')
    if source=='local':source='local-analysis'
    if source not in ('local-analysis','remote'):fail('invalid_arguments')
    db.execute('INSERT INTO summaries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',(id,sc,run,skill,version,dataset_id,status,now,fingerprint,dump(clean) if clean else None,dump(coverage) if coverage else None,str(p.get('errorCode') or '')[:80],source))
    comp={'comparable':bool(source=='remote' and previous and status=='success' and trusted(coverage)),'reason':'local_analysis' if source=='local-analysis' else 'no_previous_complete_result' if not previous else 'incomplete_current_result'}
    if comp['comparable']:comp.update(reason='same_query_scope',deltaRows=coverage['fetchedRows']-previous['coverage']['fetchedRows'])
    return {'summaryId':id,'previous':previous,'comparison':comp}

if __name__=='__main__':
    try:
        raw=sys.stdin.buffer.read(5*1024*1024+1)
        if len(raw)>5*1024*1024:fail('dataset_input_limit')
        print(dump({'ok':True,'result':main(json.loads(raw))}))
    except Failure as e:print(dump({'ok':False,'error':str(e)}))
    except Exception:print(dump({'ok':False,'error':'dataset_storage_failed'}))
