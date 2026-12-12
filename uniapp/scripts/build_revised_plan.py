from __future__ import annotations

from dataclasses import dataclass, field
from collections import defaultdict
from math import ceil
from pathlib import Path
from copy import deepcopy

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'delivery' / '空档期研发实施计划_修订版及复审.md'

CASES = {
 'FR-01':[('01','授权成功与首次建档'),('02','拒绝授权及会话过期'),('03','双用户隔离')],
 'FR-02':[('01','首页指标与明细一致'),('02','跨周统计与跳转'),('03','四入口导航及空状态')],
 'FR-03':[('01','最小输入建卡'),('02','必填和链接校验'),('03','发现与投递日期独立'),('04','疑似重复提示与继续保存')],
 'FR-04':[('01','状态筛选'),('02','三种日期口径与起止边界'),('03','关键词组合、分页和清除')],
 'FR-05':[('01','详情与编辑回显'),('02','版本冲突'),('03','状态变更时间线')],
 'FR-06':[('01','多次追加与排序'),('02','可选沟通及面试字段'),('03','事务失败不留半条记录')],
 'FR-07':[('01','完成与时间线'),('02','改期重排'),('03','结束与完成互斥'),('04','重复请求幂等')],
 'FR-08':[('01','周一至周日及跨月'),('02','今日与逾期'),('03','选日与回到今天')],
 'FR-09':[('01','称呼修改和统计同步'),('02','空称呼与保存失败')],
 'FR-10':[('01','全量 Excel 工作簿与进展一致'),('02','其他用户隔离与失败重试')],
 'FR-11':[('01','合法文件预览导入'),('02','损坏及未知版本'),('03','冲突去重和再次导入'),('04','批量回滚及旧字段迁移')],
 'FR-12':[('01','单条删除和待办联动'),('02','恢复保留进展'),('03','其他用户无权删除')],
 'FR-13':[('01','订阅授权与拒绝'),('02','到期发送与跳转'),('03','改期取消及幂等'),('04','正式模板与账号实发证据')],
 'FR-14':[('01','首卡与第二来源口径'),('02','七日更新、完成、回访'),('03','隐私与测试账号排除'),('04','仅管理员可访问指标')],
 'FR-15':[('01','清空二次确认和取消'),('02','失败回滚及提醒取消'),('03','其他用户数据隔离')],
}

@dataclass
class Task:
    id: str
    ms: str
    module: str
    name: str
    trace: str
    role: str
    people: str
    deps: list[str]
    effort: float
    artifact: str
    dod: str
    verify: str
    kind: str = 'other'
    start: int = 0
    end: int = 0

TASKS: list[Task] = []
BY_ID: dict[str,Task] = {}
def add(id,ms,module,name,trace,role,people,deps,effort,artifact,dod,verify,kind='other'):
    assert id not in BY_ID and .5 <= effort <= 3 and effort*2 == int(effort*2)
    t=Task(id,ms,module,name,trace,role,people,list(deps),effort,artifact,dod,verify,kind)
    TASKS.append(t); BY_ID[id]=t
    return id

# Each interface slice has a signed contract, two coding tasks, peer review,
# immediate L1 verification, two integration tasks and integration L1.
SLICES = [
 ('01','M1','账号','FR-01',2,2,'微信登录与用户隔离','授权、过期、隔离'),
 ('02','M1','投递卡','FR-03、FR-04',3,3,'建卡、列表与组合筛选','必填、日期、搜索、分页'),
 ('03','M2','投递卡','FR-05、FR-06',3,3,'详情编辑与进展时间线','版本冲突、追加记录'),
 ('04','M2','待跟进','FR-07、FR-08',3,3,'完成改期结束与周视图','状态互斥、跨月'),
 ('05','M2','首页','FR-02',2,2,'首页指标与周回顾','统计口径、入口联动'),
 ('06','M3','个人资料','FR-09、FR-10',3,3,'资料与全量导出','称呼、Excel、隔离'),
 ('07','M3','数据操作','FR-12、FR-15',3,3,'单条删除恢复与清空','事务、回滚、二次确认'),
 ('08','M3','订阅提醒','FR-13',3,2,'授权、调度与微信订阅消息','授权、改期、幂等、正式模板实发'),
 ('09','M3','运营指标','FR-14',2,2,'匿名事件与指标','口径、隐私'),
 ('10','M4','数据导入','FR-11',3,3,'文件校验预览与导入','文件版本、事务'),
 ('11','M4','旧数据迁移','FR-11',2,2,'去重覆盖与旧字段转换','幂等、旧字段'),
]

add('P01','M1','需求','核对SRS、字段、P0/P1/P2范围','全局','产品','全员',[],2,'决策台账','字段与范围逐项签认','需求评审记录')
add('P02','M1','验收','编写P0验收标准与原型差异','FR-01—FR-08','产品','测试、前端',['P01'],2,'验收清单','每项有正反边界和示例','用例评审')
add('P03','M1','性能','确认设备、网络、数据量与阈值','SRS第6章','产品','测试、后端',['P01'],.5,'性能基线','设备网络数据量均确定','基线签认')
add('P04','M1','外部依赖','核验微信主体、测试账号和云数据库','FR-01','产品','后端、前端',['P01'],.5,'账号及环境证据','可在正式主体下调用测试能力','账号登录实测')
add('P05','M1','外部依赖','提交订阅模板申请并记录回执','FR-13','产品','后端',['P01'],1,'模板申请回执','模板字段及审核责任人明确','平台回执核验')
add('P06','M1','隐私与数据','确认隐私文本、保留期限及删除口径','SRS第2、6章','产品','后端、测试',['P01'],1,'隐私与保留期决策','正式隐私文本和30天建议值已签认','文本与SRS核对')
add('T01','M1','测试资产','建立具体用例、冒烟与分层回归集','全局','测试','产品',['P01'],3,'用例库v1','每FR绑定具体TC ID、优先级和代码面','用例评审')
add('T02','M1','测试资产','建立自动冒烟框架与CI运行器','FR-01—FR-08','测试','前后端',['T01'],2,'冒烟框架','可运行占位路径；具体场景随功能实现补齐','CI运行记录')
add('B00','M1','基础工程','数据库迁移、鉴权底座、请求日志','SRS第2、4、6章','后端','测试',['P04'],2,'迁移及API骨架','测试库可重建；默认拒绝越权','Q00：迁移与隔离','dev')
add('F00','M1','基础工程','uni-app小程序骨架与真机样式基线','SRS第6章','前端','产品',['P02','P04'],2,'小程序骨架','四入口在真机可操作、无横向溢出','Q00：导航与窄屏','dev')
add('Q00','M1','L1','基础工程任务级验证与冒烟','SRS第2、6章','测试','前后端',['B00','F00'],1,'L1记录','B00、F00均通过；冒烟通过','迁移、权限、真机','l1')
add('R00B','M1','评审','前端复核基础后端代码','SRS第2、6章','前端','后端',['B00'],.5,'评审记录','权限与迁移风险有结论','评审清单','review')
add('R00F','M1','评审','后端复核小程序基础代码','SRS第6章','后端','前端',['F00'],.5,'评审记录','构建与错误处理有结论','评审清单','review')

MILESTONE_LAST = {'M1':'Q00'}
last_slice = None
last_ms_gate = None

def make_slice(code,ms,module,trace,be_days,fe_days,title,checks,extra=None):
    global last_slice
    base=[]
    if last_slice: base.append(last_slice)
    if last_ms_gate: base.append(last_ms_gate)
    if ms=='M1': base += ['P02','Q00','R00B','R00F']
    if ms=='M3': base += ['P20']
    if ms=='M4': base += ['P30']
    if extra: base += extra
    c=add('C'+code,ms,'接口契约',title+'接口契约',trace,'后端','前端会签、产品确认',base,1,'OpenAPI差异稿','字段、错误码、幂等及权限写明','契约样例检查','contract')
    s=add('S'+code,ms,'接口契约',title+'前端会签',trace,'前端','后端',[c],.5,'会签记录','请求响应与页面状态匹配','示例解析')
    a=add('A'+code,ms,'接口契约',title+'产品确认',trace,'产品','前后端',[s],.5,'契约签认','范围和交互口径冻结','签认检查')
    b=add('B'+code,ms,module,title+'后端实现',trace,'后端','前端',[a],be_days,'接口、迁移、单测','CI通过、含异常和权限自测','Q'+code+'：'+checks,'dev')
    f=add('F'+code,ms,module,title+'前端实现',trace,'前端','后端',[a],fe_days,'页面、交互、单测','CI通过、真机自测和错误态','Q'+code+'：'+checks,'dev')
    rb=add('RB'+code,ms,'代码评审','复核'+title+'后端PR',trace,'前端','后端',[b],.5,'评审记录','权限、事务和字段逐项复核','评审检查','review')
    rf=add('RF'+code,ms,'代码评审','复核'+title+'前端PR',trace,'后端','前端',[f],.5,'评审记录','交互、接口和隐私逐项复核','评审检查','review')
    q=add('Q'+code,ms,'L1',title+'任务级验证与冒烟',trace,'测试','前后端',[b,f],1,'L1与冒烟记录','B'+code+'、F'+code+'均通过；失败回流并重测',checks,'l1')
    ib=add('IB'+code,ms,'联调',title+'后端联调',trace,'后端','前端',[q,rb,rf],1,'联调记录','真实接口、权限与数据一致','IQ'+code+'：跨端数据','dev')
    iff=add('IF'+code,ms,'联调',title+'前端联调',trace,'前端','后端',[q,rb,rf],1,'联调版本','页面与服务端状态一致','IQ'+code+'：跨页状态','dev')
    iq=add('IQ'+code,ms,'L1',title+'联调验证与冒烟',trace,'测试','前后端',[ib,iff],1,'联调L1记录','联动通过；冒烟通过后方可合入',checks,'l1')
    last_slice=iq
    return iq

for data in SLICES[:2]: make_slice(*data)

def milestone(ms,scope,l2days):
    global last_ms_gate, last_slice
    review=add('X'+ms,ms,'代码冻结',ms+'冻结并记录缺陷修复准入',scope,'产品','全员',[last_slice],1,'冻结清单','仅缺陷修复；代码版本固定','冻结版本核对')
    l2=add('L2'+ms,ms,'L2',ms+'全功能点回归、契约与联动',scope,'测试','前后端',[review],l2days,'L2报告与执行记录','范围内具体TC全量通过；契约和跨模块检查完成','具体TC全集','l2')
    # This task is an exit review, not a substitute for a release gate.
    rev=add('E'+ms,ms,'里程碑评审',ms+'出口评审',scope,'产品','前后端、测试',[l2],.5,'出口结论','缺陷分级、范围和遗留项签认','L2报告核验')
    last_ms_gate=rev; last_slice=None
    return rev

milestone('M1','FR-01、FR-03、FR-04',2)
add('P10','M2','验收','确认进展、动作与首页交互','FR-02、FR-05—FR-08','产品','测试、前端',[last_ms_gate],2,'交互及验收稿','完成、结束、日期口径明确','验收评审')
last_ms_gate='P10'
for data in SLICES[2:5]: make_slice(*data)
add('T03','M2','测试资产','完成P0主路径自动冒烟','FR-01—FR-08','测试','前后端',[last_slice],2,'自动冒烟集','登录、建卡、进展、待办可在CI重跑','自动运行记录')
last_slice='T03'
milestone('M2','FR-02、FR-05—FR-08',3)
add('P20','M3','验收','确认资料、删除、提醒与指标口径','FR-09、10、12—15','产品','前后端、测试',[last_ms_gate],2,'P1验收稿','权限、删除、提醒和隐私签认','验收评审')
last_ms_gate='P20'
for data in SLICES[5:9]:
    extra=['P26'] if data[0]=='08' else None
    if data[0]=='08':
        add('P25','M3','外部依赖','核查订阅模板审核状态','FR-13','产品','后端',['P05','P20'],.5,'审核截图','模板字段已获批准或触发分支','平台状态核验')
        add('P26','M3','外部依赖','正式模板与账号权限门禁','FR-13','产品','后端、测试',['P25'],.5,'模板权限证据','模板已批准且正式账号具备调用权限；端到端实发留给Q92','平台权限核验')
    make_slice(*data,extra=extra)
milestone('M3','FR-09、FR-10、FR-12—FR-15',3)

def add_p2():
    global last_ms_gate
    add('P30','M4','验收','确认导入、覆盖与迁移口径','FR-11','产品','前后端、测试',[last_ms_gate],1,'P2验收稿','导入版本、冲突、回滚签认','验收评审')
    last_ms_gate='P30'
    for data in SLICES[9:]: make_slice(*data)
    milestone('M4','FR-11',2)

add_p2()

# Production and system work is part of the baseline rather than post-plan advice.
add('B90','SYS','发布工程','生产配置、迁移与回滚脚本','SRS第6章','后端','测试',[last_ms_gate],2,'部署与回滚脚本','可在预发环境演练安装和回退','Q90：部署回滚','dev')
add('F90','SYS','发布工程','小程序生产构建、签名和提审包','SRS第6章','前端','产品',[last_ms_gate],2,'提审包','正式主体构建通过真机检查','Q90：构建真机','dev')
add('Q90','SYS','L1','发布工程任务级验证与冒烟','SRS第6章','测试','前后端',['B90','F90'],1,'发布L1记录','部署和提审包验证通过；冒烟通过','部署、签名、真机','l1')
add('RB90','SYS','代码评审','前端复核部署与回滚','SRS第6章','前端','后端',['B90'],.5,'评审记录','迁移与回退路径已审','评审检查','review')
add('RF90','SYS','代码评审','后端复核提审构建','SRS第6章','后端','前端',['F90'],.5,'评审记录','配置和资源地址已审','评审检查','review')
add('B91','SYS','可靠性','备份、监控、告警及审计日志','SRS第6章','后端','测试',['B90'],2,'备份与监控配置','告警可触发，备份可读取','Q91：备份监控','dev')
add('Q91','SYS','L1','备份监控任务级验证与冒烟','SRS第6章','测试','后端',['B91'],1,'L1记录','备份、告警通过；冒烟通过','备份、告警','l1')
add('R91','SYS','代码评审','前端复核备份监控配置','SRS第6章','前端','后端',['B91'],.5,'评审记录','配置变更可追溯','评审检查','review')
add('Q92','SYS','L3','数据库恢复演练与正式账号订阅实发','SRS第6章、FR-01、FR-13','测试','后端、产品',['Q91','Q90','P26','R91'],2,'恢复与账号证据','恢复结果一致；正式账号订阅消息成功发送并跳转','TC-N-01、TC-13-04','l3')
add('Q93','SYS','L3','全流程、权限、异常与性能测试','全部','测试','前后端',['Q92'],3,'系统测试报告','性能基线、隔离和异常用例通过','TC-N-02—05','l3')
add('Q94','SYS','L3','执行全量回归和预发冒烟','全部','测试','全员',['Q93'],3,'全量回归记录','P0/P1/P2具体用例按门禁通过','TC全集','l3')
add('P91','SYS','验收','组织UAT并签认缺陷处置','全部','产品','测试、前后端',['Q94'],1,'UAT记录','真实场景通过，遗留问题有决策','UAT场景')
add('B92','SYS','发布','生产预部署与数据库迁移','SRS第6章','后端','测试',['P91','Q92'],1,'生产预部署记录','迁移成功、回滚点可用，尚不开放用户流量','Q96：生产接口','dev')
add('RB92','SYS','代码评审','前端复核生产预部署与回滚点','SRS第6章','前端','后端',['B92'],.5,'评审记录','配置和迁移变更已审','评审检查','review')
add('Q96','SYS','L1','生产后端预部署验证与冒烟','SRS第6章','测试','后端',['B92','RB92'],1,'生产后端L1记录','正式账号接口与回滚点通过；冒烟通过','生产接口、迁移','l1')
add('P92','SYS','发布','提交微信小程序审核','SRS第6章','产品','前端',['P91','Q90','Q96','P06'],.5,'提交回执','提审包、生产接口和隐私文本版本一致','平台回执')
add('P93','SYS','外部依赖','核查小程序审核通过与反馈','SRS第6章','产品','前端',['P92'],.5,'审核证据','通过后进入发布；驳回则进入返工分支','审核截图')
add('F92','SYS','发布','小程序灰度与正式版本配置','SRS第6章','前端','产品',['P93','Q90'],1,'发布版本','灰度账号可访问新版本','Q95：生产入口','dev')
add('RF92','SYS','代码评审','后端复核小程序正式版本配置','SRS第6章','后端','前端',['F92'],.5,'评审记录','接口地址和版本配置已审','评审检查','review')
add('Q95','SYS','L1','生产发布验证与冒烟','SRS第6章','测试','前后端',['F92','RF92','Q96'],1,'生产验证记录','正式账号主流程通过','生产登录、建卡、提醒','l1')
add('P94','SYS','发布','发布评审与回滚决策','全部','产品','全员',['Q95'],1,'发布结论','放行或回滚有签认','证据核验')

ROLES=['产品','后端','前端','测试']
def schedule(tasks: list[Task], holds: dict[str,int] | None = None):
    holds=holds or {}
    used={r:set() for r in ROLES}; last={r:None for r in ROLES}; ids={t.id:t for t in tasks}
    for t in tasks:
        for dep in t.deps: assert dep in ids, (t.id,dep)
        earliest=max([ids[x].end+1 for x in t.deps] or [0])
        if t.id in holds:
            earliest=max(earliest,ids['L2'+t.ms].end+1+holds[t.id]*2)
        if t.id=='P93':
            # Planning assumption only: three working days for external review.
            earliest=max(earliest,ids['P92'].end+1+6)
        if last[t.role]: earliest=max(earliest,ids[last[t.role]].end+1)
        count=int(t.effort*2); slot=earliest
        while any(x in used[t.role] for x in range(slot,slot+count)):slot+=1
        t.start=slot;t.end=slot+count-1
        used[t.role].update(range(t.start,t.end+1));last[t.role]=t.id
    for t in tasks:
        assert all(ids[x].end<t.start for x in t.deps),t.id
    for r in ROLES:
        assert len(used[r])==sum(int(t.effort*2) for t in tasks if t.role==r)
    return max(t.end for t in tasks)//2+1

base_days=schedule(TASKS)
base_dates={t.id:(t.start,t.end) for t in TASKS}
buffer_days=ceil(base_days*.2)
alloc=[buffer_days//4+(1 if i<buffer_days%4 else 0) for i in range(4)]
hold_map={'E'+m:alloc[i] for i,m in enumerate(['M1','M2','M3','M4'])}
committed_days=schedule(TASKS,hold_map)
assert committed_days==base_days+buffer_days,(committed_days,base_days,buffer_days)
milestone_ends={m:BY_ID['E'+m].end//2+1 for m in ['M1','M2','M3','M4']}

def branch_schedule(excluded: set[str], replacements: dict[str,str], milestones: list[str]):
    branch=[deepcopy(t) for t in TASKS if t.id not in excluded]
    for t in branch:
        t.deps=[replacements.get(x,x) for x in t.deps if x not in excluded or x in replacements]
    raw=schedule(branch)
    reserve=ceil(raw*.2)
    parts=[reserve//len(milestones)+(1 if i<reserve%len(milestones) else 0) for i in range(len(milestones))]
    committed=schedule(branch,{'E'+m:parts[i] for i,m in enumerate(milestones)})
    assert committed==raw+reserve
    return raw,reserve,committed

p2_excluded={t.id for t in TASKS if t.id in {'P30','XM4','L2M4','EM4'} or t.id.startswith(('C10','S10','A10','B10','F10','RB10','RF10','Q10','IB10','IF10','IQ10','C11','S11','A11','B11','F11','RB11','RF11','Q11','IB11','IF11','IQ11'))}
p2_branch=branch_schedule(p2_excluded,{'EM4':'EM3'},['M1','M2','M3'])
reminder_excluded={t.id for t in TASKS if t.id in {'P25','P26'} or t.id.startswith(('C08','S08','A08','B08','F08','RB08','RF08','Q08','IB08','IF08','IQ08'))}
reminder_branch=branch_schedule(reminder_excluded,{},['M1','M2','M3','M4'])

def slot_label(slot): return f'第{slot//2+1}天'+('上午' if slot%2==0 else '下午')
def dates(t): return slot_label(t.start)+'—'+slot_label(t.end)
def esc(s): return str(s).replace('|','／').replace('\n','；')
def md_table(headers,rows):
    return '| '+' | '.join(headers)+' |\n|'+ '|'.join(['---']*len(headers))+'|\n'+'\n'.join('| '+' | '.join(esc(v) for v in row)+' |' for row in rows)+'\n'

def topic_codes(trace):
    return [fr for fr in CASES if fr in trace]

def audit():
    refs=defaultdict(list)
    for t in TASKS:
        for fr in topic_codes(t.trace): refs[fr].append(t.id)
    assert all(refs[x] for x in CASES)
    devs=[t for t in TASKS if t.kind=='dev']
    l1=[t for t in TASKS if t.kind=='l1']
    assert all(any(t.id in q.deps and q.kind=='l1' for q in TASKS) for t in devs),[t.id for t in devs if not any(t.id in q.deps and q.kind=='l1' for q in TASKS)]
    assert all('X'+m in BY_ID and 'L2'+m in BY_ID and 'E'+m in BY_ID for m in ['M1','M2','M3','M4'])
    return refs,devs,l1
refs,devs,l1=audit()

def controlling_chain(target: str):
    previous_role={}
    latest={r:None for r in ROLES}
    for t in TASKS:
        previous_role[t.id]=latest[t.role]
        latest[t.role]=t.id
    path=[];seen=set();current=target
    while current and current not in seen:
        seen.add(current);path.append(current);t=BY_ID[current]
        candidates=list(t.deps)
        if previous_role[current]:candidates.append(previous_role[current])
        if current in hold_map:candidates.append('L2'+t.ms)
        if current=='P93':candidates.append('P92')
        current=max(candidates,key=lambda x:BY_ID[x].end) if candidates else None
    assert current is None
    return list(reversed(path))
control=controlling_chain('P94')

out=[]
out.append('# 空档期研发实施计划 修订版及复审\n')
out.append('版本 2.1。依据《空档期软件开发功能需求说明书 v1.3》。本计划包含P0、P1、P2全部功能，并把uni-app小程序、NestJS服务及PostgreSQL作为技术基线。第X天均为相对工作日；上午和下午各为0.5人天。\n')
out.append('## 1 假设与放行门禁\n')
out.append(md_table(['编号','条件或待确认项','计划处理','失败分支'],[
 ('G01','微信正式主体、测试账号、云数据库','P04完成且有账号与环境证据后才启动B00及账号开发','未通过则停止依赖任务；产品重新批准工期'),
 ('G02','微信订阅模板','P05尽早提交；P25核验审核；P26用正式账号实发后才启动C08','未获批准则FR-13不得验收；产品选择延期或正式变更SRS并重新排期'),
 ('G03','小程序提审','P92提交；P93核验审核通过后才生产部署','驳回则进入修复、定向回归、重提审分支；发布日期顺延'),
 ('G04','性能验收环境','P03确认设备、网络、数据量及阈值','未签认时Q93不能给出性能通过结论'),
 ('G05','P2数据导入范围','本基线包含FR-11；移出须由产品签认','使用不含P2的替代基线，保留L3全量P0/P1回归'),
 ('G06','删除恢复期限','按SRS建议30天设计','正式隐私文本确定前不进入P92提审'),
])+'\n')
out.append('**排期口径：**工作量是主责角色任务人天；工期缓冲是保留的工作日，不能直接与任务人天相加。接口会签、产品确认和交叉评审已单列主责任务；双端联调的协作发生在双方同一工作时段，不重复计量。其他协作若超过半天，须新增任务并重排容量。外部审核等待不记为人员工作量。\n')

out.append('## 2 需求 任务 测试用例追溯\n')
trace_rows=[]
for fr,cs in CASES.items():
    ids=[f'TC-{fr[3:]}-{n}' for n,_ in cs]
    trace_rows.append((fr,'、'.join(refs[fr][:14])+('等' if len(refs[fr])>14 else ''),'、'.join(ids),'计划；'+('P2' if fr=='FR-11' else 'P1' if fr in ['FR-09','FR-10','FR-12','FR-13','FR-14','FR-15'] else 'P0')))
trace_rows += [('SRS第2章','P01、B00、Q00','TC-N-01、TC-N-02','计划'),('SRS第4—6章','P03、B90、B91、Q92—Q95','TC-N-01—05','计划')]
out.append(md_table(['需求ID','覆盖任务ID','具体用例ID','状态'],trace_rows)+'\n')
out.append('### 具体用例定义\n')
case_rows=[]
for fr,cs in CASES.items():
    for num,name in cs:case_rows.append((f'TC-{fr[3:]}-{num}',fr,name))
case_rows += [('TC-N-01','非功能','数据库备份恢复与数据校验'),('TC-N-02','非功能','跨用户越权与会话失效'),('TC-N-03','非功能','性能基线下首屏及接口P95'),('TC-N-04','非功能','断网重试与写入幂等'),('TC-N-05','非功能','生产等价账号、构建及回滚')]
out.append(md_table(['用例ID','追溯','验证点'],case_rows)+'\n')

out.append('## 3 任务分解表 WBS\n')
out.append('**统一DoD：**开发任务须通过CI与自测；其对应L1和冒烟通过，且同组代码评审通过后才能合入。缺陷进入独立缺陷单，修复后执行影响面分析、定向回归、冒烟；缺陷工时从相应里程碑缓冲提取并留痕。所有接口契约按C→S→A→B/F→Q→IB/IF→IQ顺序执行。\n')
wbs=[]
for t in TASKS:
    wbs.append((t.id,t.ms,t.module,t.name,t.trace,t.role,t.people,'、'.join('FS:'+x for x in t.deps) or '无',t.effort,t.artifact,t.dod,t.verify,dates(t)))
out.append(md_table(['任务ID','里程碑','模块','任务名称','SRS追溯','主责','协作','前置依赖','工作量 人天','交付物','DoD','验证方式','计划起止'],wbs)+'\n')

out.append('## 4 里程碑与缓冲配置\n')
ms_ranges=[]
for m,scope,l2 in [('M1','FR-01、03、04',2),('M2','FR-02、05—08',3),('M3','FR-09、10、12—15',3),('M4','FR-11',2)]:
    freeze=BY_ID['X'+m]; full=BY_ID['L2'+m]; review=BY_ID['E'+m]
    ms_ranges.append((m,scope,dates(freeze),dates(full),dates(review),'范围内具体TC全量通过；接口契约一致；跨模块检查通过；P0/P1无阻断缺陷'))
out.append(md_table(['里程碑','功能范围','冻结','L2全量测试','出口评审','出口标准'],ms_ranges)+'\n')
out.append(md_table(['缓冲位置','预留工作日','占用日期','可使用范围','放行规则'],[(f'M{i+1}出口前',v,f"第{BY_ID['L2M'+str(i+1)].end//2+1}天测试结束后至第{BY_ID['EM'+str(i+1)].start//2+1}天评审前",'该阶段L1/L2缺陷修复、复测和契约返工','产品批准使用；测试提交定向回归及冒烟记录') for i,v in enumerate(alloc)]+[('合计',sum(alloc),'分布在四个里程碑','工期缓冲，不计作已投入人天','未使用可提前达到出口；不承接新需求')])+'\n')
out.append(md_table(['角色','净任务工作量 人天','缓冲期最大可调用容量 人天','净任务加最大容量 人天','说明'],[(r,round(sum(t.effort for t in TASKS if t.role==r),1),buffer_days,round(sum(t.effort for t in TASKS if t.role==r)+buffer_days,1),'最大可用容量，不等于已安排工作量') for r in ROLES]+[('四角色合计',round(sum(t.effort for t in TASKS),1),buffer_days*4,round(sum(t.effort for t in TASKS)+buffer_days*4,1),'缓冲容量按四人均可用计算；实际按缺陷单分配')])+'\n')
out.append('**总工期：**不含缓冲的任务最早排至第'+str(base_days)+'天；分布式工期缓冲'+str(buffer_days)+'工作日已实际插入四个出口评审之前，承诺基线为第'+str(committed_days)+'天。P92后按外部审核3个工作日排定，超过则逐日顺延；缓冲可吸收该阶段先前缺陷造成的延迟，无缺陷时允许提前通过出口，不强制空等。\n')

out.append('## 5 四角色并行安排与替代基线\n')
stage_rows=[]
for m in ['M1','M2','M3','M4','SYS']:
    arr=[t for t in TASKS if t.ms==m]
    stage_rows.append((m,f'第{min(t.start for t in arr)//2+1}—{max(t.end for t in arr)//2+1}天',
       '、'.join(t.id for t in arr if t.role=='产品'),
       '、'.join(t.id for t in arr if t.role=='后端'),
       '、'.join(t.id for t in arr if t.role=='前端'),
       '、'.join(t.id for t in arr if t.role=='测试')))
out.append(md_table(['阶段','相对日期','产品','后端','前端','测试'],stage_rows)+'\n')
out.append('**条件能力分支：**本基线包含P2导入。若G05正式批准移出FR-11，取消M4的C10—IQ11、XM4、L2M4、EM4及相关缓冲；SYS阶段依赖改为EM3，并保留Q92—Q95对P0/P1的全量测试。若G02失败，FR-13不能被静默关闭；产品须选择延期，或先修订SRS与验收范围、删除订阅片区并保留应用内待办。以下替代日期由相同半天资源调度器重新计算；触发后须生成对应的正式WBS版本。\n')
out.append(md_table(['受控分支','变更范围','净基线工期','20%缓冲','承诺工期','启用条件'],[
 ('完整范围','P0＋P1＋P2',base_days,buffer_days,committed_days,'G01/G02/G03均通过'),
 ('P2移出','取消FR-11及M4功能里程碑；系统全量验收保留',*p2_branch,'产品签署G05范围变更'),
 ('订阅能力移出','取消FR-13片区；应用内待办保留；Q92/Q95调整提醒用例',*reminder_branch,'G02失败且产品先修订SRS、验收与隐私文本'),
])+'\n')

out.append('## 6 测试 复测与发布门禁\n')
out.append(md_table(['层次','触发','执行人','范围与容量模型','通过标准','失败回流'],[
 ('L1','每个B/F开发任务完成后立即','测试','Q00、Q01—Q11、Q90、Q91、Q95及IQ01—IQ11；每组含具体TC、冒烟；1人天可执行约12个手工短用例或自动用例加人工核对','对应开发任务、评审及冒烟通过才合入','缺陷单→修复→影响面分析→定向回归→冒烟；使用阶段缓冲'),
 ('L2','每个X冻结后','测试','M1 2天、M2 3天、M3 3天、M4 2天；该范围具体TC全量、接口契约、跨模块联动；用例按手工20分钟/条、自动2分钟/条先估算并在Q01复核','范围内用例100%执行；P0/P1无阻断缺陷','只修不增；修复后重跑受影响用例和本里程碑全量集'),
 ('L3','所有开发及L2通过后','测试','Q92恢复与正式账号2天；Q93权限、异常、性能3天；Q94全量回归3天；UAT与生产冒烟另列','SRS第6章门槛、正式账号证据、恢复与回滚证据齐全','高风险缺陷阻断提审；修复后定向回归、冒烟，必要时全量重跑'),
 ('自动化与记录','每次变更','测试','P0主流程、权限隔离、导出导入及提醒幂等优先自动化；执行记录含版本、环境、用例、结果、缺陷ID','CI有稳定结果；人工用例有证据','不稳定脚本标记隔离并补人工验证，不得假报通过'),
])+'\n')
out.append('**生产放行链：**Q94全量回归→P91 UAT→P92提审→P93微信审核通过→B92/F92生产发布→Q95正式账号生产冒烟→P94发布或回滚决策。微信审核等待是外部日历风险，不能作为测试通过证据。\n')

out.append('## 7 功能点 代码模块映射与变更回归\n')
mapping={
 'FR-01':('api/auth、api/users；mini/login','TC-01、TC-N-02'),
 'FR-02':('api/dashboard；mini/home','TC-02、TC-03、TC-06—08'),
 'FR-03':('api/cards；mini/card-form','TC-03、TC-04、TC-02'),
 'FR-04':('api/cards/search；mini/cards','TC-04、TC-03'),
 'FR-05':('api/cards/:id；mini/card-detail','TC-05—07'),
 'FR-06':('api/updates；mini/progress','TC-06、TC-02、TC-05'),
 'FR-07':('api/actions；mini/actions','TC-07、TC-08、TC-13'),
 'FR-08':('api/actions/query；mini/week','TC-08、TC-07、TC-02'),
 'FR-09':('api/users；mini/profile','TC-09、TC-01'),
 'FR-10':('api/exports；mini/profile','TC-10、TC-N-02'),
 'FR-11':('api/imports；mini/import','TC-11、TC-03—08'),
 'FR-12':('api/cards/delete；mini/card-detail','TC-12、TC-02、TC-13'),
 'FR-13':('api/reminders；mini/reminders','TC-13、TC-07、TC-12'),
 'FR-14':('api/metrics；admin/metrics','TC-14、TC-N-02'),
 'FR-15':('api/users/purge；mini/profile','TC-15、TC-02—04、TC-13'),
}
out.append('以下为拟建正式版模块；仓库创建后，T01须把逻辑名替换成真实路径。每次改动均执行“影响面分析→表中定向回归→冒烟”。\n')
out.append(md_table(['功能点','受影响模块 接口 页面','定向回归集','责任人'],[(k,*v,'测试') for k,v in mapping.items()])+'\n')

out.append('## 8 风险 应对与条件分支\n')
out.append(md_table(['风险','概率','影响','措施及触发','责任人'],[
 ('正式账号或数据库晚于P04','中','M1不能开工','P04阻断B00/F00；产品批准新起点','产品'),
 ('订阅模板未获批','中','M3 FR-13无法验收','P25/P26阻断C08；延期或SRS变更分支','产品'),
 ('微信审核驳回','中','正式发布日期顺延','P93记录原因；修复、定向回归、重提审','产品、前端'),
 ('单后端及单测试成为瓶颈','高','跨里程碑延期','半天资源账本监测；阶段缓冲只用于缺陷与返工','产品'),
 ('数据删除或导入误伤','低','重大数据事故','隔离、事务、恢复演练及TC-N-01/02','后端、测试'),
 ('L2用例超出容量','中','出口失真','Q01按具体TC实测；超出则调整L2及承诺日期','测试'),
 ('性能问题发现过晚','中','L3返工','P03前置基线；M2/M3每次L2做轻量性能采样','后端、测试'),
 ('代码评审或契约返工','中','L1合入延迟','RB/RF、S/A显式排期；使用阶段缓冲','前后端'),
])+'\n')

role_eff={r:sum(t.effort for t in TASKS if t.role==r) for r in ROLES}
dev_count=len(devs);l1_count=len(l1);l2_tasks=[t for t in TASKS if t.kind=='l2'];l3_tasks=[t for t in TASKS if t.kind=='l3']
out.append('## 9 独立复审与量化结论\n')
out.append(md_table(['核验项','复审结果','证据或算法'],[
 ('任务唯一性与粒度',f'{len(TASKS)}项，全部0.5—3人天','生成时校验ID唯一、半天粒度及上下限'),
 ('净工作量',f'{sum(role_eff.values()):g}人天','逐项求和；产品'+str(role_eff['产品'])+'、后端'+str(role_eff['后端'])+'、前端'+str(role_eff['前端'])+'、测试'+str(role_eff['测试'])),
 ('缓冲',f'{buffer_days}工作日，等于基线{base_days}天的{buffer_days/base_days:.1%}','分配到M1—M4出口；未把日历工期误当任务人天'),
 ('承诺工期',f'第{committed_days}天；外部审核超期另行顺延','基线'+str(base_days)+'天＋已插入的分布缓冲'+str(buffer_days)+'天'),
 ('开发与L1',f'{dev_count}项开发、{l1_count}项L1','每项开发均有直接依赖的Q或IQ；均含冒烟'),
 ('L2与L3',f'{len(l2_tasks)}项L2共{sum(x.effort for x in l2_tasks):g}人天；{len(l3_tasks)}项L3共{sum(x.effort for x in l3_tasks):g}人天','四里程碑全量＋恢复、正式账号、性能、全量回归'),
 ('需求覆盖',f'{len(CASES)}/{len(CASES)}项FR有任务及具体用例','FR-01—FR-15逐项检查'),
 ('依赖与角色容量','无环、无悬空FS、无前置未完成即开工、无半天重叠','拓扑次序调度；各角色占用slot集合无重复'),
 ('发布工程','有部署、提审、审批、生产冒烟、回滚决策','B90—B92、F90—F92、P92—P94、Q90—Q95'),
 ('控制链',f'第1—{committed_days}天的资源约束链可追踪','结合FS依赖、单角色顺序、四处分布缓冲和微信审核等待追溯P94'),
 ('残余条件风险','微信模板及审核是外部条件，不能由内部排期消除','G02/G03放行或触发分支；不计作已完成缺陷'),
])+'\n')
out.append('**受资源约束的排期控制链：**'+' → '.join(control)+'。该链以P94为终点，包含FS依赖和单人角色顺序；四处缓冲及P92后的3工作日外部审核等待已计入总工期。\n')
out.append(md_table(['上一轮问题','修复证据','复审状态'],[
 ('I-01 缓冲全部后置','M1—M4各出口前分配缓冲，按缺陷单调用','已修复'),
 ('I-02 订阅模板门禁过晚','P05提前申请，P25/P26先于C08，失败走受控分支','内部计划已修复；实际审核待外部证据'),
 ('I-03 发布工程缺失','B90—B92、F90—F92、P92—P94、Q95/Q96','已修复'),
 ('I-04 L2容量未证明','具体TC清单；M1/M2/M3/M4为2/3/3/2人天，Q01复核实际速率','已修复；执行前按用例实测更新'),
 ('I-05 恢复及正式账号证据不足','Q92恢复演练和正式订阅实发；Q93性能权限','已修复'),
 ('I-06 联调半天过短','每片区双端联调各1人天、IQ验证1人天，另有阶段缓冲','已修复'),
 ('I-07 缓冲单位混淆','角色净人天、26天工期缓冲、104人天最大可调用容量分列','已修复'),
 ('I-08 条件范围无工期','完整155天、P2移出134天、订阅移出146天','已修复；触发后生成对应正式WBS'),
 ('I-09 性能模型过晚','P03前置确认基线，M2/M3 L2采样，Q93系统性能','已修复'),
 ('I-10 只有用例组号','FR-01—FR-15均有具体TC编号及描述','已修复'),
 ('I-11 半天交接未标记','所有WBS日期精确到上午或下午，调度器校验','已修复'),
 ('I-12 资源依赖未入关键链','调度器串行同角色任务并追溯资源约束控制链','已修复'),
 ('I-13 代码评审缺失','每片区RB/RF交叉评审、发布代码复核','已修复'),
 ('I-14 自动化范围不明','T02框架、T03完成P0自动冒烟，Q94全量回归','已修复'),
 ('I-15 环境版本和复位缺失','B00可重建测试库，L1/L2执行记录要求记录环境与版本','已修复；Q01落实记录模板'),
])+'\n')
out.append('**复审结论：内部排期与追溯缺陷已按半天资源账本修复；在G01—G06门禁按时通过的条件下计划可执行。正式审核时间和订阅模板结果仍为外部条件，未通过时不得按本基线宣称已交付，须执行分支排期。**\n')

OUT.parent.mkdir(parents=True,exist_ok=True)
OUT.write_text('\n'.join(out),encoding='utf-8')
print(f'{OUT}\nTasks={len(TASKS)} base_days={base_days} buffer_days={buffer_days} total_days={committed_days} net_effort={sum(role_eff.values()):g} dev={dev_count} l1={l1_count}')
