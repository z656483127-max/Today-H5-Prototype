# -*- coding: utf-8 -*-
import json, re
d=json.load(open(r"C:\todaycap\view-data\memory.json",encoding='utf-8'))
facts=[f for f in d['facts'] if f.get('actor','').startswith('own-29f1a908') and f.get('scope','global')=='global']
for f in facts: f['_t']=(f.get('topic') or '')
HAN=re.compile(r'[\u4e00-\u9fff]+')
def bigrams(s):
    out=[]
    for run in HAN.findall(str(s).lower()):
        if len(run)==1: out.append(run)
        for i in range(len(run)-1): out.append(run[i:i+2])
    return out
STOP=set(['什么','怎么','一下','可以','我的','你的','现在','今天','明天','帮我','给我','有没','没有','哪个','时候','我们','平时','最近','怎么样','哪儿','哪里'])
def lexical(q,k=5):
    qt=set(b for b in bigrams(q) if b not in STOP)
    out=[]
    for f in facts:
        ov=len(qt & set(bigrams(f['text'])))
        if ov: out.append((ov,f))
    out.sort(key=lambda x:(-x[0], x[1].get('heat',0)))
    return [f for _,f in out[:k]]
CONCEPTS=[
 dict(name='居住', trig=r'住|搬家|搬到|小区|住址|老家|城市|哪里人', terms=['搬家','搬到','住在','居住','住址','小区','城市','老家','西安']),
 dict(name='饮食', trig=r'吃|喝|口味|忌口|过敏|饮食|爱吃|爱喝|讨厌吃|咖啡|茶', terms=['喜欢喝','喜欢','爱吃','咖啡','美式','茶','饮料','口味','过敏','忌口','不吃','海鲜','芒果','花生']),
 dict(name='家庭', trig=r'老婆|老公|妻子|丈夫|爱人|对象|媳妇|家人|父母|爸爸|妈妈|爸|妈', terms=['老婆','妻子','老公','丈夫','爱人','对象','媳妇','爸爸','妈妈','父亲','母亲','家人']),
 dict(name='宠物', trig=r'宠物|猫|狗|养|柯基', terms=['猫','狗','柯基','橘猫','宠物','养了']),
 dict(name='车辆', trig=r'车|开车|座驾|车牌', terms=['沃尔沃','车牌','座驾','开车','XC60','车']),
 dict(name='工作', trig=r'工作|上班|职业|职位|做什么|干嘛|公司|单位', terms=['工作','上班','公司','职位','产品经理','经理','职业','项目']),
 dict(name='健康', trig=r'健康|睡眠|睡|运动|锻炼|体重|体检|身体|跑步|打球|拳击', terms=['睡','睡眠','起床','运动','跑步','拳击','羽毛球','体检','体重','健康']),
 dict(name='学习', trig=r'学|学习|课|研究|技能|考试', terms=['学习','学','研究','课程','考试','编程','Rust']),
]
def concept_list(q,k=8):
    ts=set(); groups=0
    for c in CONCEPTS:
        if re.search(c['trig'], q): ts.update(c['terms']); groups+=1
    if not ts: return [],0
    out=[]
    for f in facts:
        hay=f['text']+' '+f['_t']
        m=sum(len(t) for t in ts if t and t in hay)
        if m: out.append((m,f))
    out.sort(key=lambda x:(-x[0], x[1].get('heat',0)))
    return [f for _,f in out[:k]], groups
def rrf(lists,k=60):
    sc={}
    for li in lists:
        for i,f in enumerate(li):
            sc[f['factId']]=sc.get(f['factId'],0)+1/(k+i+1)
    ordered=sorted(sc.items(), key=lambda x:-x[1])
    byid={f['factId']:f for f in facts}
    return [byid[i] for i,_ in ordered[:5]]
def expanded(q):
    lex=lexical(q); con,_=concept_list(q)
    return rrf([lex,con])
tests=[
 ('我住在哪个城市', ['搬家到西安']),
 ('我平时爱喝什么', ['喜欢喝美式']),
 ('我吃什么会过敏', ['过敏']),
 ('我老婆叫什么', ['妻子']),
 ('我家养了什么宠物', ['柯基','橘猫','猫叫小花']),
 ('我开什么车', ['沃尔沃']),
 ('我什么时候交季度报告', ['季度报告']),
 ('我最近睡眠怎么样', ['睡眠很差']),
 ('我妈妈生日什么时候', ['妈妈下个月生日']),
 ('我是做什么工作的', ['产品经理']),
 ('我周末一般怎么运动', ['跑步','羽毛球']),
 ('我下周三要干嘛', ['季度报告','交房租']),
 ('我家在哪个城市', ['搬家到西安']),
 ('我有什么忌口', ['过敏']),
 ('我平时都去哪儿出差', ['成都出差']),
 ('我养的那只小狗叫什么', ['柯基']),
 ('我之前说过喜欢什么咖啡', ['美式']),
 ('我睡得好不好', ['睡眠很差']),
]
def hit(rows, keys): return any(any(k in f['text'] for k in keys) for f in rows)
b_ok=e_ok=0
print(f"{'query':<16} {'baseline':<9} {'expanded':<9} expanded top5 (contains target?)")
for q,keys in tests:
    b=lexical(q); e=expanded(q); bh=hit(b,keys); eh=hit(e,keys); b_ok+=bh; e_ok+=eh
    print(f"{q:<16} {'HIT' if bh else 'miss':<9} {'HIT' if eh else 'miss':<9} {[ ('*' if any(k in f['text'] for k in keys) else '')+f['text'][:22] for f in e ]}")
print(f"\nbaseline hit: {b_ok}/{len(tests)}  |  expanded(RRF lexical+concept) hit: {e_ok}/{len(tests)}")
# 反例/噪音检查：扩展是否引入明显跑题（如无关 query）
noise=['今天天气怎么样','帮我写个周报模板','明天几点开会']
for q in noise:
    e=expanded(q); con,_=concept_list(q)
    print(f"noise [{q}] -> lexical={[f['text'][:18] for f in lexical(q)]} concept={[f['text'][:18] for f in con]}")
