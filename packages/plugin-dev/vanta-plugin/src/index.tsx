import { render } from 'solid-js/web';
import App from './app/App';

const root = document.getElementById('root');
if (root) {
  render(() => <App />, root);
} else {
  console.error('Root element not found');
}
