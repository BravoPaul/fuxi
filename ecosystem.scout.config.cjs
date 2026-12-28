module.exports = {
  apps: [
    {
      name: 'fuxi-sku-scout',
      script: 'bin/fuxi-scout.mjs',
      cwd: '/root/apps/fuxi',
      max_memory_restart: '200M',
      autorestart: true,
      restart_delay: 10000,
      out_file: 'logs/scout-out.log',
      error_file: 'logs/scout-err.log',
      time: true,
      env: {
        TZ: 'Asia/Shanghai',
        NODE_ENV: 'production',
      },
    },
  ],
};
