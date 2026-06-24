import os

os.chdir('/home/cyber_lord/Jarvis_Chatbot')

with open('index.html', 'r', encoding='utf-8') as f:
    content = f.read()

style_start = content.find('<style>')
style_end = content.find('</style>', style_start)

css_content = content[style_start + len('<style>'):style_end]

script_start = content.rfind('<script>')
script_end = content.find('</script>', script_start)

js_content = content[script_start + len('<script>'):script_end]

if css_content.startswith('\n'): css_content = css_content[1:]
if js_content.startswith('\n'): js_content = js_content[1:]

new_index = content[:style_start] + '<link rel="stylesheet" href="styles.css">' + content[style_end + len('</style>'):script_start] + '<script src="app.js"></script>' + content[script_end + len('</script>'):]

with open('styles.css', 'w', encoding='utf-8') as f:
    f.write(css_content)

with open('app.js', 'w', encoding='utf-8') as f:
    f.write(js_content)

with open('index.html', 'w', encoding='utf-8') as f:
    f.write(new_index)
