require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const formidable = require('form-data');

const app = express();
const PORT = process.env.PORT || 3000;
const DEFAULT_UPLOADER_API_URL = 'https://api.defaultuploader.com/v1/get-upload-url';
const SECRET_TOKEN = process.env.DEFAULT_UPLOADER_SECRET_TOKEN || process.env.SECRET_TOKEN;

if (!SECRET_TOKEN) {
  console.error('❌ SECRET_TOKEN не найден! Добавьте переменную окружения DEFAULT_UPLOADER_SECRET_TOKEN или SECRET_TOKEN');
}

// CORS — разрешаем абсолютно всем
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  credentials: false
}));

// Для предварительных OPTIONS запросов
app.options('*', cors());

// Увеличиваем лимиты для больших файлов (до 50 МБ в JSON теле, хотя файлы идут через multipart)
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Health check — для мониторинга Render
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Главный эндпоинт — получает fileName и fileType
app.post('/get-upload-url', async (req, res) => {
  console.log(`📥 Запрос от ${req.ip || req.socket.remoteAddress}, origin: ${req.headers.origin || 'unknown'}`);
  
  try {
    let fileName, fileType;

    // Поддержка и JSON, и form-data (multipart)
    if (req.is('multipart/form-data')) {
      // Если файл пришёл как multipart (с file полем)
      const form = new formidable();
      const { fields } = await new Promise((resolve, reject) => {
        form.parse(req, (err, fields, files) => {
          if (err) reject(err);
          else resolve({ fields, files });
        });
      });
      fileName = fields.fileName || fields.name;
      fileType = fields.fileType || fields.type;
    } else {
      // Обычный JSON
      fileName = req.body?.fileName;
      fileType = req.body?.fileType;
    }

    if (!fileName || !fileType) {
      return res.status(400).json({
        error: 'fileName and fileType are required',
        received: { fileName, fileType, body: req.body }
      });
    }

    console.log(`📤 Запрашиваю uploadUrl для: ${fileName} (${fileType})`);

    // Отправляем запрос в Default Uploader
    const formData = new (require('form-data'))();
    formData.append('fileName', fileName);
    formData.append('fileType', fileType);

    const response = await fetch(DEFAULT_UPLOADER_API_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${SECRET_TOKEN}`,
        ...formData.getHeaders()
      },
      body: formData
    });

    const responseText = await response.text();
    let data = {};

    try {
      data = responseText ? JSON.parse(responseText) : {};
    } catch (e) {
      console.error('❌ Ошибка парсинга ответа от Default Uploader:', responseText.substring(0, 200));
      return res.status(502).json({
        error: 'Invalid JSON response from Default Uploader',
        raw: responseText.substring(0, 500)
      });
    }

    if (!response.ok) {
      console.error(`❌ Default Uploader вернул ошибку ${response.status}:`, data);
      return res.status(response.status).json({
        error: data.error || data.message || 'Default Uploader request failed',
        details: data
      });
    }

    // Извлекаем uploadUrl и fileId (поддерживаем разные форматы ответа)
    const uploadUrl = data.uploadUrl || data.upload_url || data.url || data.data?.uploadUrl;
    const fileId = data.fileId || data.file_id || data.id || data.data?.fileId;

    if (!uploadUrl || !fileId) {
      console.error('❌ Неожиданный ответ от Default Uploader:', data);
      return res.status(502).json({
        error: 'Default Uploader response missing uploadUrl or fileId',
        received: data
      });
    }

    console.log(`✅ Успешно: fileId = ${fileId}`);

    return res.json({ 
      success: true,
      uploadUrl, 
      fileId 
    });

  } catch (error) {
    console.error('❌ Ошибка в /get-upload-url:', error);
    return res.status(500).json({
      error: 'Internal server error',
      message: error.message
    });
  }
});

// Для совместимости с PUT-запросами (если фронт шлёт напрямую)
app.put('/upload-direct', async (req, res) => {
  res.status(405).json({ error: 'Используйте /get-upload-url сначала, потом загружайте файл по полученному uploadUrl' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Default Uploader proxy запущен на порту ${PORT}`);
  console.log(`📡 CORS: разрешены все источники`);
  console.log(`🔑 SECRET_TOKEN: ${SECRET_TOKEN ? '✅ установлен' : '❌ ОТСУТСТВУЕТ!'}`);
});