---
"sentix-ai": patch
---

New question type: `location_request` (`{ kind, label, required? }`). The visitor's answer arrives as `message.location: { latitude, longitude, name?, address? }`, checked by the server against the question it sent. The widget shows a "Share my location" card (browser geolocation, a typed-address fallback, "Skip" when optional), WhatsApp sends Meta's own location request message and reads the visitor's location message, and guided flows get a `locate` node. Coordinates are written into the model's text and the stored history, and kept out of every server event.
