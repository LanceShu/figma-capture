#!/usr/bin/env node
const { spawn } = require('child_process');
const path = require('path');
const scriptPath = path.join(__dirname, '..', 'dist', 'index.js');
spawn('node', [scriptPath], { stdio: 'inherit' });
