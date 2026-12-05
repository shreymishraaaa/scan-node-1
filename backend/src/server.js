require('dotenv').config();

const app = require('./App');

const PORT = process.env.PORT || 5001;

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be set to a random value of at least 32 characters');
}

app.listen(PORT, (error) => {
  // Express 5 passes listen errors (e.g. EADDRINUSE) to this callback instead of throwing.
  if (error) {
    console.error(error.code === 'EADDRINUSE'
      ? `Port ${PORT} is already in use: another ScanNode backend is probably running. Stop it or set a different PORT.`
      : `Could not start server: ${error.message}`);
    process.exit(1);
  }
  console.log(`ScanNode server running on port ${PORT}`);
});
