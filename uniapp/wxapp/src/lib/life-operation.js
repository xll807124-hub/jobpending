/**
 * CLOUD-12 helpers for habit destination prompts and 202/processing settlement.
 * Kept free of request/env imports for Node unit tests.
 */

export async function settleCloudOperation(result, { poll } = {}) {
  const operationId = result?.id || result?.operation_id || result?.operationId || ''
  const pending = result?.httpStatus === 202
    || result?.status === 'processing'
    || result?.code === 'OPERATION_PROCESSING'
  if (!pending) return { status: 'completed', operationId: '', result }

  if (!operationId) {
    return {
      status: 'processing',
      operationId: '',
      result,
      message: '提交结果确认中，但未返回操作 ID，请稍后刷新列表核对，此时不能当作已完成。',
    }
  }
  if (typeof poll !== 'function') {
    return {
      status: 'processing',
      operationId,
      result,
      message: '提交结果确认中，请保留原操作 ID 查询或重试，此时不能当作云端完成',
    }
  }
  const op = await poll(operationId)
  if (op?.status === 'completed') return { status: 'completed', operationId, result: op.result || op }
  if (op?.status === 'failed') {
    return { status: 'failed', operationId, result: op, message: op.message || '操作失败，请保留原操作 ID 后重试' }
  }
  return {
    status: 'processing',
    operationId,
    result: op,
    message: '提交结果确认中，请保留原操作 ID 查询或重试，此时不能当作云端完成',
  }
}

export function promptHabitSaveDestination({ showModal } = {}) {
  const present = showModal || (typeof uni !== 'undefined' ? uni.showModal.bind(uni) : null)
  return new Promise(resolve => {
    if (typeof present !== 'function') {
      resolve('dismiss')
      return
    }
    present({
      title: '如何保存这个习惯？',
      content: '当前不能写入云端。可去登录后保存到账号，或仅保存在本机。',
      confirmText: '保存在本机',
      cancelText: '去登录',
      success(result) {
        if (result.confirm) resolve('local')
        else resolve('login')
      },
      fail() {
        resolve('dismiss')
      },
    })
  })
}
