const q = new URLSearchParams(location.search);
if (q.has('locked')) document.getElementById('locked').hidden = false;
else if (q.has('wrong')) document.getElementById('wrong').hidden = false;
