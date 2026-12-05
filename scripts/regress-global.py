# Repository-owned, isolated-account regression. No embedded credentials or TLS bypass.
import argparse, json, os, sys, urllib.request, urllib.error, http.cookiejar, ssl, uuid

def validate(status, body, field=None):
    assert status == 200, f'HTTP {status}: {body}'
    assert isinstance(body, dict) and body and body.get('object') != 'error', 'invalid JSON envelope'
    if field: assert field in body and isinstance(body[field], list), f'missing list {field}'

def run(base, username, password, insecure=False):
    jar=http.cookiejar.CookieJar(); context=ssl._create_unverified_context() if insecure else ssl.create_default_context()
    opener=urllib.request.build_opener(urllib.request.HTTPSHandler(context=context),urllib.request.HTTPCookieProcessor(jar)); failures=[]; passed=[]
    def req(url, body=None, method='GET'):
        data=json.dumps(body).encode() if body is not None else None
        r=urllib.request.Request(base+url,data=data,method=method,headers={'Content-Type':'application/json','Origin':base,'X-Requested-With':'fetch'})
        try:
            with opener.open(r,timeout=30) as response: return response.status,json.loads(response.read())
        except urllib.error.HTTPError as error:
            try: body=json.loads(error.read())
            except Exception: body={}
            return error.code,body
    def check(name, fn):
        try: fn(); passed.append(name); print('PASS',name)
        except Exception as error: failures.append(name); print('FAIL',name,str(error))
    def login():
        st,b=req('/api/auth/login/password',{'account':username,'password':password},'POST');validate(st,b);assert b.get('ownerId') and any(c.name=='tomorrow_session' for c in jar)
    check('login with real session',login)
    for route,field in [('feed','items'),('tasks','items'),('skills','items'),('routines','items'),('insight-board',None),('relations',None),('atlas',None),('x9/feed',None),('briefs?view=batch',None)]:
        check(route,lambda route=route,field=field:validate(*req('/api/tomorrow/'+route),field))
    def preference_roundtrip():
        ident='reg-'+uuid.uuid4().hex; created=False
        def metadata(operation):
            status,b=req('/api/tomorrow/manage')
            if status==404: return {}
            validate(status,b)
            snap=b.get('snapshot') or b.get('preferences') or {}
            return {'operationId':operation,'expectedVersion':snap.get('version'),'expectedHash':snap.get('contentHash')}
        try:
            body={'id':ident,'text':'synthetic-regression-'+ident,**metadata(ident+'-create')}
            created=True
            st,b=req('/api/tomorrow/preferences',body,'POST');validate(st,b)
            st,replay=req('/api/tomorrow/preferences',body,'POST');validate(st,replay)
            st,rows=req('/api/tomorrow/preferences');validate(st,rows,'items');assert len([r for r in rows['items'] if r.get('id')==ident])==1,'idempotency/readback'
        finally:
            if created:
                st,current=req('/api/tomorrow/preferences');validate(st,current,'items')
                if any(r.get('id')==ident for r in current['items']):
                    st,b=req('/api/tomorrow/preferences/'+ident,metadata(ident+'-delete'),'DELETE');validate(st,b)
                st,rows=req('/api/tomorrow/preferences');validate(st,rows,'items');assert not any(r.get('id')==ident for r in rows['items']),'cleanup failed'
    check('preference CAS/readback/idempotency/cleanup',preference_roundtrip)
    def logout(): validate(*req('/api/tomorrow/authn/logout',{},'POST'))
    check('logout',logout)
    def unauthorized():
        status,_=req('/api/tomorrow/tasks');assert status==401,f'expected 401, got {status}'
    check('logout invalidates session',unauthorized)
    print(f'PASS={len(passed)} FAIL={len(failures)}');return 1 if failures else 0

def main():
    p=argparse.ArgumentParser();p.add_argument('--base',default=os.getenv('REGRESS_BASE'));p.add_argument('--user',default=os.getenv('REGRESS_USER'));p.add_argument('--password',default=os.getenv('REGRESS_PASSWORD'));p.add_argument('--insecure',action='store_true',help='explicit local self-signed certificate opt-in');p.add_argument('--self-test',action='store_true');a=p.parse_args()
    if a.self_test:
        validate(200,{'items':[]},'items')
        for st,b in [(500,{'items':[]}),(200,{'object':'error'}),(200,{'wrong':[]})]:
            try: validate(st,b,'items')
            except AssertionError: continue
            raise AssertionError('false positive accepted')
        return 0
    if not a.base or not a.user or not a.password:p.error('supply isolated test account via REGRESS_BASE/REGRESS_USER/REGRESS_PASSWORD')
    if not a.base.startswith(('https://','http://127.0.0.1:','http://localhost:')):p.error('HTTPS or explicit loopback HTTP required')
    return run(a.base.rstrip('/'),a.user,a.password,a.insecure)
if __name__=='__main__':sys.exit(main())
