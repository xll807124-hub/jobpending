from pathlib import Path
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'delivery'/'空档期首期MVP功能清单.docx'

items=[
('P0','账号与数据','微信身份授权、首次建档及会话恢复（FR-01）。用户取消授权时可回到说明页；重新进入后找回本人数据。','让用户持续记录，并保证不同用户的数据隔离。','高'),
('P0','投递卡','两项必填快速建卡：岗位名称或投递卡标题、来源渠道（FR-03）；保存后立即进入原卡详情。','降低首次记录门槛，尽快完成第一条机会记录。','中'),
('P0','投递卡','按需补充公司、独立岗位字段、链接、发现与投递日期、地点、薪资、简历版本、材料和备注（FR-03、05）。','将跨渠道岗位信息收在一处，避免反复查找。','中'),
('P0','投递卡','查看和编辑原卡；状态支持待投递、已投递、沟通中、面试中、Offer、结束（FR-05）。','让同一岗位从发现到结果始终保有一条主记录。','中'),
('P0','投递卡','列表展示状态、来源及下一动作；按状态、发现／投递／最后进展日期和关键词组合筛选（FR-04）。','快速找回需要处理的岗位，减少遗漏和重复查找。','中'),
('P0','进展时间线','追加投递、沟通、面试、反馈或结果记录，保留日期、状态和说明（FR-06）。','留下可回看的进展依据，避免只记得当前状态。','高'),
('P0','进展时间线','按需补充联系方式、沟通要点、面试轮次、反馈与结果（FR-06）。','下次回复或面试前能找到关键上下文，同时维持低负担输入。','中'),
('P0','下一动作','为投递卡设置下一动作及日期；动作与日期必须成对填写（FR-07）。','把“之后要做什么”直接绑定岗位，不依赖额外待办工具。','中'),
('P0','下一动作','支持完成、改期、结束；分别留痕，改期后同步更新待办与提醒计划（FR-07）。','避免过期动作长期堆积，并区分已执行与不再执行。','高'),
('P0','待跟进','按日期列出待处理动作，标出今天及逾期；周视图可选日、翻周和回到今天（FR-08）。','让用户按日期找回下一步，形成再次打开产品的理由。','中'),
('P0','首页','展示推进中、今日及逾期、本周新增、本周有进展等指标及最近动作（FR-02）。','打开后即知道当前进度和最需要处理的事项。','中'),
('P0','数据规则','服务端按用户隔离数据；保存失败保留输入，重复提交防重，关键写入采用事务（SRS第2、6章）。','避免求职记录串号、重复或只保存一半。','高'),
('P1','我的','修改称呼，查看投递卡、推进中和待跟进数量（FR-09）。','给用户稳定的个人入口与清晰的数据概览。','低'),
('P1','数据掌控','导出本人投递卡、进展和下一动作的 Excel 工作簿（.xlsx）备份（FR-10）。','用户可自行留存完整记录，降低数据丢失顾虑。','中'),
('P1','数据掌控','单条删除并二次确认；按既定保留策略支持恢复（FR-12）。','允许纠错，同时避免误删后无法找回。','中'),
('P1','数据掌控','清空本人投递数据时显示影响数量并再次确认；失败整体回滚（FR-15）。','让用户掌握数据去留，防止批量误操作。','高'),
('P1','提醒','用户主动授权后发送微信订阅消息；到期提醒可回到原卡，完成或改期后取消旧提醒（FR-13）。','帮助用户及时处理回复、准备和面试事项。','高'),
('P1','需求验证','匿名汇总首卡、第二来源、七日内更新、待办完成及七日后回访指标（FR-14）。','检验用户是否持续补记和找回，而非只看访问量。','中'),
('P1','隐私与可靠性','展示本地草稿／云端同步状态、隐私说明；建立备份、恢复与错误追踪（SRS第2、6章）。','让用户理解数据去向，并为正式运营提供恢复能力。','高'),
]

d=Document(); sec=d.sections[0]
sec.page_width=Inches(8.5); sec.page_height=Inches(11)
sec.top_margin=sec.bottom_margin=Inches(.66)
sec.left_margin=sec.right_margin=Inches(.64)

for name,size,bold,pre,post in [('Normal',9.5,False,0,5),('Title',19,True,0,11),('Heading 1',12,True,10,5)]:
 st=d.styles[name]; st.font.name='Microsoft YaHei';st.font.size=Pt(size);st.font.bold=bold;st.font.color.rgb=RGBColor(0,0,0)
 st._element.rPr.rFonts.set(qn('w:eastAsia'),'Microsoft YaHei')
 st.paragraph_format.space_before=Pt(pre);st.paragraph_format.space_after=Pt(post);st.paragraph_format.line_spacing=1.2
for node in d.styles['Title']._element.xpath('.//w:pBdr'):node.getparent().remove(node)

d.add_paragraph('空档期首期MVP功能清单',style='Title')
p=d.add_paragraph('版本 1.1  |  依据软件开发功能需求说明书 v1.3  |  2026年11月30日')
p.style='Normal'
d.add_paragraph('首期目标是让求职者完成“记录一条岗位机会—补记一次进展—按日期找回并处理下一步”的闭环。清单包含SRS的P0核心功能及首期交付的P1配套功能；P2数据导入与旧数据迁移不在首期MVP内。当前Vue网页仅为交互原型，以下功能以uni-app小程序正式版为交付目标。')
d.add_heading('优先级与复杂度口径',1)
d.add_paragraph('P0：首期不可缺少的记录与跟进闭环。P1：首期正式使用所需的配套能力。复杂度为相对判断：低=单一界面或简单接口；中=多字段或跨页面接口；高=涉及身份权限、事务、外部平台或多个数据模块联动。复杂度不是工期估算。')
d.add_heading('功能清单',1)
t=d.add_table(rows=1,cols=5);t.alignment=WD_TABLE_ALIGNMENT.CENTER;t.style='Table Grid';t.autofit=False
widths=[.5,.94,3.15,1.98,.55]
headers=['优先级','功能模块','功能描述','预期价值','复杂度']
for i,w in enumerate(widths):t.columns[i].width=Inches(w)
for i,x in enumerate(headers):t.rows[0].cells[i].text=x;t.rows[0].cells[i].width=Inches(widths[i])
for row in items:
 cells=t.add_row().cells
 for i,x in enumerate(row):cells[i].text=x;cells[i].width=Inches(widths[i])
for ri,row in enumerate(t.rows):
 trPr=row._tr.get_or_add_trPr(); no_split=OxmlElement('w:cantSplit'); trPr.append(no_split)
 for ci,c in enumerate(row.cells):
  c.vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.CENTER
  tcPr=c._tc.get_or_add_tcPr(); sh=OxmlElement('w:shd');sh.set(qn('w:fill'),'E8EEE7' if ri==0 else ('F8F9F7' if ri%2==0 else 'FFFFFF'));tcPr.append(sh)
  for para in c.paragraphs:
   para.paragraph_format.space_before=Pt(2);para.paragraph_format.space_after=Pt(2);para.paragraph_format.line_spacing=1.15
   if ci in (0,4):para.alignment=WD_ALIGN_PARAGRAPH.CENTER
   for run in para.runs:run.font.name='Microsoft YaHei';run.font.size=Pt(8.2);run.font.bold=ri==0
  if ri==0:
   for para in c.paragraphs:
    for run in para.runs:run.font.color.rgb=RGBColor(0,0,0)
row=t.rows[0];trPr=row._tr.get_or_add_trPr();rep=OxmlElement('w:tblHeader');rep.set(qn('w:val'),'true');trPr.append(rep)

d.add_heading('首期边界',1)
d.add_paragraph('数据导入与旧记录批量迁移为P2；存款续航、记账、副业记录、健康打卡、职业经历素材库、技能提升计划、社区、收费和AI解析不纳入首期。微信订阅消息依赖平台模板审核和用户主动授权；未获授权时，页面内待跟进仍可使用。')
d.add_paragraph('首期验收关注三类实际行为：能否以最少输入建立不同来源的投递卡；能否在原卡补记沟通或面试；能否按日期再次找回并处理下一动作。')
footer=sec.footer.paragraphs[0];footer.alignment=WD_ALIGN_PARAGRAPH.CENTER;footer.text='空档期首期MVP功能清单'
OUT.parent.mkdir(parents=True,exist_ok=True);d.save(OUT)
print(OUT)
