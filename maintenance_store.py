"""Separate upgrade and army storage, each with its own revisions and snapshots."""
import copy,hashlib,json,os,re,threading,uuid
from datetime import datetime,timezone
from pathlib import Path
from rule_schema import validate_rules,KNOWN
from catalog_schema import validate_keyword_targets
from card_images import update_card_thumbnails
from command_requirements import validate as validate_command_requirements
import card_numeric_ids
ROOT=Path(__file__).resolve().parent;LOCK=threading.Lock()
CONFIG={'upgrades':('data/upgrades.json','cards'),'armies':('data/armies.json','armies'),'commands':('data/catalog-definitions.json','commands'),'keywords':('data/catalog-definitions.json','keywords')}
KEYWORD_TIMINGS={'global','army_building','setup','deployment','command','activation_start','activation','activation_end','movement','attack','defense','end_round'}
ACTION_TYPES={'action','double-action','free-action','free-exhaust'}

def validate_action_types(record):
    # Missing/null is unknown (including old snapshots); [] explicitly means no card action.
    value=record.get('actionTypes')
    if value is not None and (not isinstance(value,list)or any(not isinstance(v,str)or v not in ACTION_TYPES for v in value)or len(value)!=len(set(value))):
        raise ValueError('actionTypes 必须为不重复的行动类型数组或 null')
def encode(v):return (json.dumps(v,ensure_ascii=False,indent=2)+'\n').encode('utf8')
def hashof(b):return hashlib.sha256(b).hexdigest()
def write(path,content):
    path.parent.mkdir(parents=True,exist_ok=True);tmp=path.with_name('.'+path.name+'.'+uuid.uuid4().hex+'.tmp')
    try:
        with tmp.open('xb')as f:f.write(content);f.flush();os.fsync(f.fileno())
        os.replace(tmp,path)
    finally:tmp.unlink(missing_ok=True)
def read(kind):
    filename,key=CONFIG[kind]
    with LOCK:content=(ROOT/filename).read_bytes()
    return {'revision':hashof(content),'catalog':json.loads(content),'recordsKey':key}
def validate(kind,card):
    if kind=='keywords':
        if not isinstance(card,dict)or not isinstance(card.get('id'),str)or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,150}',card['id']):raise ValueError('词条 ID 只能包含小写字母、数字、下划线和连字符')
        validate_action_types(card)
        name=card.get('name')
        if not isinstance(name,dict)or any(not isinstance(name.get(lang),str)for lang in ('en','zh'))or not any(name[lang].strip()for lang in ('en','zh')):raise ValueError('请填写至少一个词条名称；中英文名称字段必须是文本')
        for field in ('summary','full'):
            if not isinstance(card.get(field),str):raise ValueError('简写和完整规则必须是文本')
        timing=card.get('timing')
        if not isinstance(timing,list)or any(not isinstance(t,str)or t not in KEYWORD_TIMINGS for t in timing)or len(timing)!=len(set(timing)):raise ValueError('请选择有效且不重复的词条时机')
        if card.get('status')not in (None,'needs_review','reviewed','unresolved','english_only'):raise ValueError('词条校对状态无效')
        if 'upstreamIds'in card and (not isinstance(card['upstreamIds'],list)or any(type(i)is not int or i<=0 for i in card['upstreamIds'])):raise ValueError('上游词条 ID 必须是正整数数组')
        return
    if kind=='commands':
        if not isinstance(card,dict):raise ValueError('战术卡必须是 JSON 对象')
        if not isinstance(card.get('id'),str)or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,150}',card['id']):raise ValueError('战术卡 ID 无效')
        name=card.get('name')
        if 'requirements' in card:validate_command_requirements(card['requirements'])
        if not isinstance(name,dict)or not isinstance(name.get('en'),str)or not name['en'].strip():raise ValueError('战术卡需要英文名称')
        if name.get('zh')is not None and not isinstance(name.get('zh'),str):raise ValueError('中文名称必须是字符串')
        pips=card.get('pips')
        if type(pips)is not int or not 0<=pips<=9:raise ValueError('游戏点数（pips）必须是 0–9 的整数')
        slot=card.get('slotPips')
        if slot is not None and (type(slot)is not int or not 1<=slot<=4):raise ValueError('写表槽位点数必须是 1–4 的整数或 null')
        if not isinstance(card.get('factions')or[],list)or any(type(f)is not int for f in card.get('factions')or[]):raise ValueError('factions 必须是军队 ID 数组')
        for un in card.get('unlockedBy')or[]:
            if not isinstance(un,dict)or 'id'not in un or un.get('propertyName')not in ('units','upgrades'):raise ValueError('unlockedBy 需要 {id, propertyName}')
        groups=card.get('requiredUnitGroups',[])
        if not isinstance(groups,list):raise ValueError('必须同时存在的单位条件需要分组数组')
        for group in groups:
            if not isinstance(group,list)or not group:raise ValueError('每个必需单位组至少选择一个单位版本')
            if any(type(uid)not in (int,str)or not str(uid).isdigit()or int(uid)<=0 for uid in group):raise ValueError('必需单位组需要有效的上游单位 ID')
            if len({str(uid)for uid in group})!=len(group):raise ValueError('同一条件组不能重复选择同一单位版本')
        for field in ('description','orders'):
            value=card.get(field)
            if value is not None and (not isinstance(value,dict)or any(not isinstance(value.get(k),str)for k in ('en','zh')if k in value)):raise ValueError(field+' 必须是 {en,zh} 文本对象')
        image=card.get('image')
        if image and (not isinstance(image,str)or not image.startswith('assets/')):
            raise ValueError('卡图必须使用 assets/ 下的相对路径')
        return
    if not isinstance(card,dict)or not isinstance(card.get('id'),str)or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,150}',card['id']):raise ValueError('记录 ID 无效')
    if kind=='upgrades':
        validate_action_types(card)
        if card.get('usageMode') not in (None, 'normal', 'exhaust', 'expend'):
            raise ValueError('升级卡使用方式必须为正常、横置或一次性')
        if 'affiliationIds' in card:
            known={str(a['id']) for a in json.loads((ROOT/'data/catalog-definitions.json').read_bytes()).get('affiliations',[])}
            values=card['affiliationIds']
            if not isinstance(values,list) or any(not isinstance(v,str) or v not in known for v in values) or len(values)!=len(set(values)):
                raise ValueError('升级卡组织必须为有效且不重复的组织 ID 数组')
        if not isinstance(card.get('name'),dict)or any(not isinstance(card['name'].get(k),str)for k in ['en','zh'])or not card['name']['en'].strip():raise ValueError('升级卡需要中英文名称字段')
        if card.get('points')is not None and(type(card['points'])is not int or card['points']<0):raise ValueError('费用必须为非负整数或 null')
        if not isinstance(card.get('slotIds'),list)or any(type(x)is not int or not 1<=x<=30 for x in card['slotIds']):raise ValueError('slotIds 必须为槽位 ID 数组')
        if card.get('usage')not in ['unit_upgrade','counterpart','campaign']:raise ValueError('升级用途无效')
        validate_rules(card.get('rules'))
        if card['rules'].get('slotTypes',card['slotIds'])!=card['slotIds']:raise ValueError('升级的槽位类型与规则 slotTypes 必须一致')
        assets=card.get('assets')
        if not isinstance(assets,dict):raise ValueError('assets 必须为对象')
        if assets.get('front'):
            path=(ROOT/assets['front']).resolve()
            if not str(assets['front']).startswith('assets/')or not path.is_relative_to((ROOT/'assets').resolve())or not path.is_file():raise ValueError('卡图必须是存在的 assets 相对文件')
        if not isinstance(card.get('description'),dict)or any(not isinstance(card['description'].get(k),list)or any(not isinstance(s,str)for s in card['description'][k])for k in ['en','zh']):raise ValueError('卡文 en/zh 必须为文本数组')
        for k in ['keywords','weapons','requirementsText']:
            if not isinstance(card.get(k),list):raise ValueError(k+' 必须为数组')
        keywords=card['keywords']+[k for w in card['weapons'] for k in w.get('keywords',[])]
        if any(k.get('parameterRefs') is not None or k.get('parameterRef') is not None for k in keywords):
            definitions=json.loads((ROOT/'data/catalog-definitions.json').read_bytes())
            units=json.loads((ROOT/'data/units.json').read_bytes())['units']
            for keyword in keywords:validate_keyword_targets(keyword,definitions,units)
        if not isinstance(card.get('review'),dict)or card['review'].get('status')not in ['needs_review','reviewed']:raise ValueError('校对状态无效')
        if 'dualSided' in card and type(card['dualSided']) is not bool:raise ValueError('dualSided 必须为布尔值')
        if card.get('back') is not None:
            back=card['back']
            if not isinstance(back,dict):raise ValueError('背面必须为对象')
            if any(k in back for k in ('points','slotIds','rules','restrictions','id','numericId','dualSided','back')):raise ValueError('费用、槽位、数字 ID 与选择规则由两面共用，不能写入背面')
            if back.get('legacyId') is not None and (not isinstance(back['legacyId'],str) or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,150}',back['legacyId']) or back['legacyId']==card['id']):raise ValueError('背面旧 ID 无效')
            # Validate the printed face with the same schema and shared constraints.
            face={**card,**{k:back.get(k) for k in ('name','description','keywords','weapons','assets','actionTypes','usageMode')}}
            face.pop('back',None);face.pop('dualSided',None)
            if not card.get('dualSided') and isinstance(face.get('name'),dict) and face['name'].get('en')=='':
                face['name']={**face['name'],'en':'Unpublished face'}
            validate('upgrades',face)
        elif card.get('dualSided'):raise ValueError('双面卡需要背面名称、卡文、词条、武器与卡图字段')

    else:
        if not isinstance(card.get('name'),str)or not card['name'].strip():raise ValueError('军表需要名称')
        if card.get('mode')not in ['standard','recon']:raise ValueError('模式无效')
        if type(card.get('pointsLimit'))is not int or card['pointsLimit']<=0:raise ValueError('点数上限无效')
        defs=json.loads((ROOT/'data/catalog-definitions.json').read_bytes())
        if card.get('armyId')not in [a['id']for a in defs['armies']]:raise ValueError('军队 ID 不存在')
        for key in ['units','commandIds','options']:
            if not isinstance(card.get(key),list):raise ValueError(key+' 必须为数组')
        instances=set()
        for u in card['units']:
            if not isinstance(u,dict)or not isinstance(u.get('unitId'),str)or not isinstance(u.get('instanceId'),str)or not isinstance(u.get('upgrades'),list):raise ValueError('军表单位需 unitId、instanceId 与 upgrades')
            if u['instanceId']in instances:raise ValueError('单位实例 ID 不能重复')
            instances.add(u['instanceId'])
            for c in u['upgrades']:
                if not isinstance(c,dict)or not isinstance(c.get('upgradeId'),str)or not isinstance(c.get('instanceId'),str):raise ValueError('军表升级需 upgradeId 与 instanceId')
                if c['instanceId']in instances:raise ValueError('升级实例 ID 不能重复')
                instances.add(c['instanceId'])
                if c.get('face','front') not in ('front','back','both'):raise ValueError('升级显示状态必须为 front、back 或 both')
        validate_rules(card.get('rules',{}))
def save(kind,card,revision,create=False,restoring=False):
    validate(kind,card);filename,key=CONFIG[kind];path=ROOT/filename
    with LOCK:
        old=path.read_bytes()
        if hashof(old)!=revision:raise FileExistsError('该模块源文件已被修改，请重新载入；草稿不会被覆盖。')
        catalog=json.loads(old);index=next((i for i,c in enumerate(catalog[key])if c['id']==card['id']),None)
        if index is None and not(create and kind in ('armies','upgrades','commands','keywords')):raise ValueError('没有此记录；不能修改固定 ID')
        if index is not None and create:raise ValueError('ID 已存在')
        if kind=='upgrades':
            card=copy.deepcopy(card)
            card_numeric_ids.assign(catalog,key,card,catalog[key][index] if index is not None else None,restoring=restoring)
        if kind in ('upgrades','commands'):
            previous=catalog[key][index] if index is not None else {}
            def image_references(value):
                if kind=='commands':return (value.get('image'),value.get('thumbnail'))
                return tuple((face.get('assets',{}).get('front'),face.get('assets',{}).get('thumbnail'))
                             for face in (value,value.get('back')or{}))
            if image_references(card)!=image_references(previous):
                card=copy.deepcopy(card);update_card_thumbnails(ROOT,card,kind)
        stamp=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ');snapshot=stamp+'-'+hashof(old)[:12]+'.json';write(ROOT/'history'/kind/snapshot,old)
        if index is None:catalog[key].append(copy.deepcopy(card))
        else:catalog[key][index]=copy.deepcopy(card)
        catalog['updatedAt']=datetime.now(timezone.utc).isoformat();content=encode(catalog);write(path,content)
        return {'revision':hashof(content),'card':card,'snapshot':snapshot}
def delete(kind, record_id, revision):
    filename, key = CONFIG[kind]
    path = ROOT / filename
    with LOCK:
        old = path.read_bytes()
        if hashof(old) != revision:
            raise FileExistsError('该模块源文件已被修改，请重新载入后再删。')
        catalog = json.loads(old)
        index = next((i for i, c in enumerate(catalog[key]) if c['id'] == record_id), None)
        if index is None:
            raise ValueError('没有此记录')
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
        snapshot = stamp + '-' + hashof(old)[:12] + '.json'
        write(ROOT / 'history' / kind / snapshot, old)
        removed=catalog[key].pop(index)
        if kind=='upgrades':card_numeric_ids.retire(catalog,removed)
        catalog['updatedAt'] = datetime.now(timezone.utc).isoformat()
        content = encode(catalog)
        write(path, content)
        return {'revision': hashof(content), 'snapshot': snapshot}
def history(kind):return [{'file':p.name,'size':p.stat().st_size}for p in sorted((ROOT/'history'/kind).glob('*.json'),reverse=True)]
def restore(kind,name,record_id,revision):
    if not re.fullmatch(r'\d{8}T\d{6}\.\d{6}Z-[a-f0-9]{12}\.json',name):raise ValueError('历史文件名无效')
    _,key=CONFIG[kind];old=json.loads((ROOT/'history'/kind/name).read_bytes());card=next((c for c in old[key]if c['id']==record_id),None)
    if card is None:raise ValueError('此版本没有该记录')
    missing=kind in ('armies','upgrades') and not any(c['id']==record_id for c in read(kind)['catalog'][key])
    return save(kind,card,revision,create=missing,restoring=True)
def delete_army(record_id,revision):
    path=ROOT/CONFIG['armies'][0]
    with LOCK:
        old=path.read_bytes()
        if hashof(old)!=revision:raise FileExistsError('军表源文件已修改，请重新载入。')
        catalog=json.loads(old)
        if not any(c['id']==record_id for c in catalog['armies']):raise ValueError('军表不存在')
        stamp=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ');snapshot=stamp+'-'+hashof(old)[:12]+'.json';write(ROOT/'history/armies'/snapshot,old)
        catalog['armies']=[c for c in catalog['armies']if c['id']!=record_id];catalog['updatedAt']=datetime.now(timezone.utc).isoformat();content=encode(catalog);write(path,content)
        return {'revision':hashof(content),'snapshot':snapshot}


def save_image(kind, record_id, image_bytes, revision, face="front"):
    import io
    from PIL import Image
    if kind not in ("upgrades", "commands"):
        raise ValueError("只支持升级卡与战术卡卡图")
    if not isinstance(record_id, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,150}", record_id):
        raise ValueError("记录 ID 无效")
    if face not in ("front", "back") or (kind != "upgrades" and face != "front"):
        raise ValueError("卡图面向无效")
    if not image_bytes:
        raise ValueError("图片为空")
    try:
        probe = Image.open(io.BytesIO(image_bytes))
        probe.verify()
    except Exception:
        raise ValueError("不是有效的图片文件")
    image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    filename, key = CONFIG[kind]
    path = ROOT / filename
    with LOCK:
        old = path.read_bytes()
        if hashof(old) != revision:
            raise FileExistsError("该模块源文件已被修改，请重新载入；草稿不会被覆盖。")
        catalog = json.loads(old)
        index = next((i for i, c in enumerate(catalog[key]) if c["id"] == record_id), None)
        if index is None:
            raise ValueError("没有此记录；不能修改固定 ID")
        card = catalog[key][index]
        if face == "back" and not (card.get("dualSided") and card.get("back")):
            raise ValueError("请先保存双面卡及背面数据")
        if kind == "commands":
            rel = f"assets/command-cards/{record_id}.webp"
        else:
            rel = f"assets/upgrade-cards/{record_id}-{face}-{hashof(image_bytes)[:12]}.webp"
        abs_path = ROOT / rel
        abs_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = abs_path.with_name("." + abs_path.name + "." + uuid.uuid4().hex + ".tmp")
        try:
            image.save(tmp, format="WEBP", quality=90, method=6)
            os.replace(tmp, abs_path)
        finally:
            tmp.unlink(missing_ok=True)
        if kind == "commands":
            card["image"] = rel
        else:
            printed = card["back"] if face == "back" else card
            printed.setdefault("assets", {})["front"] = rel
            printed["assets"].pop("portrait", None)
        update_card_thumbnails(ROOT, card, kind)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
        snapshot = stamp + "-" + hashof(old)[:12] + ".json"
        write(ROOT / "history" / kind / snapshot, old)
        catalog["updatedAt"] = datetime.now(timezone.utc).isoformat()
        content = encode(catalog)
        write(path, content)
        return {"revision": hashof(content), "card": card, "snapshot": snapshot, "front": rel}
