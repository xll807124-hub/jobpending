const encoder = new TextEncoder()

function escapeXml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function columnName(index) {
  let name = ''
  for (let value = index + 1; value; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name
  return name
}

function worksheet(rows, widths) {
  const lastColumn = columnName(rows[0].length - 1)
  const columns = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')
  const data = rows.map((row, rowIndex) => {
    const cells = row.map((value, index) => `<c r="${columnName(index)}${rowIndex + 1}" s="${rowIndex === 0 ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`).join('')
    return `<row r="${rowIndex + 1}">${cells}</row>`
  }).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastColumn}${rows.length}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columns}</cols><sheetData>${data}</sheetData><autoFilter ref="A1:${lastColumn}${rows.length}"/></worksheet>`
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(bytes) {
  let value = 0xffffffff
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function zipStore(files) {
  const parts = []
  const directory = []
  let offset = 0
  for (const [name, content] of files) {
    const filename = encoder.encode(name)
    const data = encoder.encode(content)
    const crc = crc32(data)
    const local = new Uint8Array(30)
    const localView = new DataView(local.buffer)
    localView.setUint32(0, 0x04034b50, true)
    localView.setUint16(4, 20, true)
    localView.setUint32(14, crc, true)
    localView.setUint32(18, data.length, true)
    localView.setUint32(22, data.length, true)
    localView.setUint16(26, filename.length, true)
    parts.push(local, filename, data)

    const central = new Uint8Array(46)
    const centralView = new DataView(central.buffer)
    centralView.setUint32(0, 0x02014b50, true)
    centralView.setUint16(4, 20, true)
    centralView.setUint16(6, 20, true)
    centralView.setUint32(16, crc, true)
    centralView.setUint32(20, data.length, true)
    centralView.setUint32(24, data.length, true)
    centralView.setUint16(28, filename.length, true)
    centralView.setUint32(42, offset, true)
    directory.push(central, filename)
    offset += local.length + filename.length + data.length
  }
  const directoryLength = directory.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true)
  endView.setUint16(8, files.length, true)
  endView.setUint16(10, files.length, true)
  endView.setUint32(12, directoryLength, true)
  endView.setUint32(16, offset, true)
  const result = new Uint8Array(offset + directoryLength + end.length)
  let position = 0
  for (const part of [...parts, ...directory, end]) { result.set(part, position); position += part.length }
  return result
}

export function buildExcelBackup(jobs, profile, exportedAt = new Date().toISOString()) {
  const cards = [['卡片ID', '投递卡标题', '公司', '岗位', '来源渠道', '岗位链接', '发现或投递日期', '当前状态', '下一动作', '下一动作日期', '动作已完成', '面试材料提示', '备注', '创建日期']]
  const updates = [['进展ID', '所属卡片ID', '投递卡标题', '进展日期', '当时状态', '进展说明']]
  for (const job of jobs) {
    cards.push([job.id, job.title, job.company, job.role, job.source, job.link, job.date, job.status, job.nextAction, job.nextDate, job.actionDone ? '是' : '否', job.material, job.note, job.createdAt])
    for (const update of job.updates || []) updates.push([update.id, job.id, job.title, update.date, update.status, update.note])
  }
  const info = [['项目', '内容'], ['文件类型', '空档期投递卡 Excel 备份'], ['格式版本', '1'], ['导出时间', exportedAt], ['用户称呼', profile?.name || ''], ['投递卡数量', String(jobs.length)], ['进展记录数量', String(updates.length - 1)], ['使用说明', '投递卡与进展记录通过卡片ID关联；请妥善保管文件。'], ['恢复说明', '当前演示版仅支持导出；Excel 导入功能尚未开发。']]
  const sheets = [worksheet(cards, [38, 32, 24, 28, 18, 48, 20, 15, 36, 18, 16, 35, 50, 20]), worksheet(updates, [38, 38, 32, 18, 15, 70]), worksheet(info, [22, 75])]
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="投递卡" sheetId="1" r:id="rId1"/><sheet name="进展记录" sheetId="2" r:id="rId2"/><sheet name="备份说明" sheetId="3" r:id="rId3"/></sheets></workbook>`
  const relationships = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font><font><b/><sz val="11"/><color rgb="FF264B32"/><name val="Microsoft YaHei"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8F0E5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`
  const rootRelationships = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  return zipStore([['[Content_Types].xml', types], ['_rels/.rels', rootRelationships], ['xl/workbook.xml', workbook], ['xl/_rels/workbook.xml.rels', relationships], ['xl/styles.xml', styles], ...sheets.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, sheet])])
}
