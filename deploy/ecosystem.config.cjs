module.exports = {
  apps: [
    {
      name: 'juragan-fx',
      script: 'npx',
      args: 'tsx server.ts',
      cwd: '/var/www/juragan-fx',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
      },
      error_file: '/var/log/juragan-fx/error.log',
      out_file: '/var/log/juragan-fx/out.log',
      time: true,
    },
  ],
};
