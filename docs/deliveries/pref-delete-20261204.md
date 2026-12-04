# 偏好DELETE加固
基线ccfdb64；分支gpt/pref-delete。基线实际已有DELETE路由，不重复新增。本批修正MANAGE_BYPASS=1时不存在/跨owner目标误报成功；保留合法原请求回执重放，真实CAS删除后返回snapshot，统一parseJsonObject及private响应头。旧关态行为保持，不宣称关态也使用管理CAS。
Jenna：开MANAGE_BYPASS=1；DELETE /api/tomorrow/preferences/{id}，同源会话，JSON {expectedVersion,expectedHash,operationId}；三者与已有管理CAS一致，expectedHash来自当前GET /api/tomorrow/manage.snapshot，operationId客户端唯一。同一原载荷重试幂等；409刷新并重新确认，不偷偷自动覆盖。成功{object:'preference',removed:true,snapshot}，用新snapshot替换本地版本，再GET偏好确认。404同时表示无此条目或不属于本人。JSON生产管理写口原503边界保留。
三轮复核：①核实已有入口和新CAS调用②真实SQLite+实际DELETE处理器，鉴权/解析边界替身，删除/读回/版本冲突/跨owner/幂等③全量2435/2435 exit0、专项1组组合、架构13/13及24/35，diffcheck通过。未真实HTTP/Jenna点击/部署；未改前端或冻结反例。受保护store保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。
