# 聚会邀请提报 · 多候选协商版
# 零依赖 Node 服务，不需要 npm install
FROM node:20-alpine

# 时区设成上海，否则日志和「几分钟前」都不对
ENV TZ=Asia/Shanghai
RUN apk add --no-cache tzdata && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone

WORKDIR /app

# 只拷运行必需的东西，示例数据 / 截图 / v1 备份不进镜像
COPY server.js ./
COPY public ./public

# 数据目录：云平台把持久卷挂到这里，重启/发版数据才不会丢。
# 注意用 ENV 的默认值形式，让平台注入的 DATA_DIR 能覆盖它（免费版没用持久卷，会指向别处）
ENV DATA_DIR=/data
RUN mkdir -p /data /app/data

# 用非 root 用户跑，两个可能的数据目录都给它写权限
RUN addgroup -S app && adduser -S app -G app && \
    chown -R app:app /data /app
USER app

ENV PORT=4173
EXPOSE 4173

# 容器编排层会打 /api/state 判断健康状态
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||4173)+'/api/state',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "server.js"]
