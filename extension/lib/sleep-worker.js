self.onmessage = (e) => setTimeout(() => self.postMessage({ id: e.data.id }), e.data.ms);
