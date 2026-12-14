// AppAudioBridge — captures one application's audio (e.g. Discord) with Windows per-process loopback
// and streams it to the Game Clips Generator page over a local WebSocket.
//
//   GET  http://127.0.0.1:8791/apps                    -> JSON list of apps currently playing audio
//   WS   ws://127.0.0.1:8791/capture?exe=Discord.exe   -> one JSON text frame {rate,channels}, then
//                                                        binary frames of 16-bit interleaved stereo PCM
//   (or ?pid=1234)
//
// Only answers pages from the allowed origins below, so other websites can't listen.
// Needs Windows 10 2004+ / Windows 11.
//
// Build (x64 Native Tools prompt):  cl /nologo /EHsc /O2 /std:c++17 /MT AppAudioBridge.cpp

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#include <tlhelp32.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audiopolicy.h>
#include <audioclientactivationparams.h>
#include <wrl/client.h>
#include <wrl/implements.h>
#include <string>
#include <vector>
#include <map>
#include <set>
#include <thread>
#include <atomic>
#include <algorithm>
#include <cstdio>

#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "mmdevapi.lib")
#pragma comment(lib, "ole32.lib")

using Microsoft::WRL::ComPtr;
using namespace Microsoft::WRL;

static const int PORT = 8791;
static const char* ALLOWED_ORIGINS[] = { "https://ttv.2guysandabusiness.com" };

static bool originAllowed(const std::string& o) {
  for (auto a : ALLOWED_ORIGINS) if (o == a) return true;
  // local development
  if (o.rfind("http://localhost:", 0) == 0 || o.rfind("http://127.0.0.1:", 0) == 0 || o == "http://localhost" || o == "http://127.0.0.1") return true;
  return false;
}

static void logf(const char* fmt, ...) {
  SYSTEMTIME t; GetLocalTime(&t);
  printf("[%02d:%02d:%02d] ", t.wHour, t.wMinute, t.wSecond);
  va_list ap; va_start(ap, fmt); vprintf(fmt, ap); va_end(ap);
  printf("\n"); fflush(stdout);
}

// ---------------------------------------------------------------- processes
struct Proc { DWORD pid, parent; std::wstring exe; };
static std::map<DWORD, Proc> snapshotProcs() {
  std::map<DWORD, Proc> m;
  HANDLE s = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (s == INVALID_HANDLE_VALUE) return m;
  PROCESSENTRY32W e{ sizeof(e) };
  if (Process32FirstW(s, &e)) do { m[e.th32ProcessID] = { e.th32ProcessID, e.th32ParentProcessID, e.szExeFile }; } while (Process32NextW(s, &e));
  CloseHandle(s);
  return m;
}
static bool ieq(const std::wstring& a, const std::wstring& b) { return _wcsicmp(a.c_str(), b.c_str()) == 0; }
// Walk up while the parent is the same program, so the whole app (all its helper processes) is captured.
static DWORD rootOf(DWORD pid, const std::map<DWORD, Proc>& m) {
  auto it = m.find(pid);
  if (it == m.end()) return pid;
  DWORD cur = pid; int guard = 0;
  for (;;) {
    auto c = m.find(cur); if (c == m.end()) break;
    auto p = m.find(c->second.parent);
    if (p == m.end() || !ieq(p->second.exe, it->second.exe) || ++guard > 32) break;
    cur = p->first;
  }
  return cur;
}
static DWORD findRootByExe(const std::wstring& exe) {
  auto m = snapshotProcs();
  for (auto& kv : m) if (ieq(kv.second.exe, exe)) return rootOf(kv.first, m);
  return 0;
}
static std::string toUtf8(const std::wstring& w) {
  if (w.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string s(n, 0); WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &s[0], n, nullptr, nullptr); return s;
}
static std::wstring fromUtf8(const std::string& s) {
  if (s.empty()) return {};
  int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
  std::wstring w(n, 0); MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &w[0], n); return w;
}
static std::string jsonEsc(const std::string& s) {
  std::string o; for (char c : s) { if (c == '"' || c == '\\') { o += '\\'; o += c; } else if ((unsigned char)c < 0x20) o += ' '; else o += c; } return o;
}

// Apps that currently have an audio session on any active output device.
static std::string listAppsJson() {
  std::set<DWORD> pids;
  ComPtr<IMMDeviceEnumerator> en;
  if (SUCCEEDED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en)))) {
    ComPtr<IMMDeviceCollection> col;
    if (SUCCEEDED(en->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &col))) {
      UINT n = 0; col->GetCount(&n);
      for (UINT i = 0; i < n; i++) {
        ComPtr<IMMDevice> dev; if (FAILED(col->Item(i, &dev))) continue;
        ComPtr<IAudioSessionManager2> mgr;
        if (FAILED(dev->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr, (void**)mgr.GetAddressOf()))) continue;
        ComPtr<IAudioSessionEnumerator> se; if (FAILED(mgr->GetSessionEnumerator(&se))) continue;
        int c = 0; se->GetCount(&c);
        for (int k = 0; k < c; k++) {
          ComPtr<IAudioSessionControl> ctl; if (FAILED(se->GetSession(k, &ctl))) continue;
          ComPtr<IAudioSessionControl2> ctl2; if (FAILED(ctl.As(&ctl2))) continue;
          if (ctl2->IsSystemSoundsSession() == S_OK) continue;
          DWORD pid = 0; if (SUCCEEDED(ctl2->GetProcessId(&pid)) && pid) pids.insert(pid);
        }
      }
    }
  }
  auto m = snapshotProcs();
  std::map<DWORD, std::wstring> roots;
  for (DWORD p : pids) { auto it = m.find(p); if (it == m.end()) continue; DWORD r = rootOf(p, m); roots[r] = it->second.exe; }
  std::string j = "[";
  bool first = true;
  for (auto& kv : roots) {
    if (!first) j += ","; first = false;
    j += "{\"pid\":" + std::to_string(kv.first) + ",\"exe\":\"" + jsonEsc(toUtf8(kv.second)) + "\"}";
  }
  return j + "]";
}

// ---------------------------------------------------------------- process loopback capture
class ActivationHandler : public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase, IActivateAudioInterfaceCompletionHandler> {
public:
  HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  ComPtr<IAudioClient> client;
  HRESULT result = E_FAIL;
  ~ActivationHandler() { CloseHandle(done); }
  STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation* op) override {
    HRESULT hrAct = E_FAIL; ComPtr<IUnknown> unk;
    HRESULT hr = op->GetActivateResult(&hrAct, &unk);
    if (SUCCEEDED(hr) && SUCCEEDED(hrAct)) { unk.As(&client); result = S_OK; }
    else result = FAILED(hr) ? hr : hrAct;
    SetEvent(done);
    return S_OK;
  }
};

static HRESULT startProcessCapture(DWORD pid, ComPtr<IAudioClient>& client, ComPtr<IAudioCaptureClient>& cap, HANDLE ev, WAVEFORMATEX& wf) {
  AUDIOCLIENT_ACTIVATION_PARAMS ap{};
  ap.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  ap.ProcessLoopbackParams.TargetProcessId = pid;
  ap.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
  PROPVARIANT pv{}; pv.vt = VT_BLOB; pv.blob.cbSize = sizeof(ap); pv.blob.pBlobData = (BYTE*)&ap;
  auto h = Make<ActivationHandler>();
  ComPtr<IActivateAudioInterfaceAsyncOperation> op;
  HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &pv, h.Get(), &op);
  if (FAILED(hr)) return hr;
  if (WaitForSingleObject(h->done, 5000) != WAIT_OBJECT_0) return HRESULT_FROM_WIN32(ERROR_TIMEOUT);
  if (FAILED(h->result)) return h->result;
  client = h->client;
  wf = {}; wf.wFormatTag = WAVE_FORMAT_PCM; wf.nChannels = 2; wf.nSamplesPerSec = 48000; wf.wBitsPerSample = 16;
  wf.nBlockAlign = 4; wf.nAvgBytesPerSec = 48000 * 4;
  hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    200000, 0, &wf, nullptr);
  if (FAILED(hr)) return hr;
  if (FAILED(hr = client->GetService(IID_PPV_ARGS(&cap)))) return hr;
  if (FAILED(hr = client->SetEventHandle(ev))) return hr;
  return client->Start();
}

// ---------------------------------------------------------------- tiny HTTP / WebSocket
static bool sendAll(SOCKET s, const char* d, size_t n) {
  while (n) { int k = send(s, d, (int)std::min<size_t>(n, 1 << 20), 0); if (k <= 0) return false; d += k; n -= k; }
  return true;
}
static bool wsSend(SOCKET s, int opcode, const void* data, size_t n) {
  unsigned char h[10]; size_t hl = 2;
  h[0] = 0x80 | opcode;
  if (n < 126) h[1] = (unsigned char)n;
  else if (n < 65536) { h[1] = 126; h[2] = (unsigned char)(n >> 8); h[3] = (unsigned char)n; hl = 4; }
  else { h[1] = 127; for (int i = 0; i < 8; i++) h[2 + i] = (unsigned char)(((unsigned long long)n) >> (56 - 8 * i)); hl = 10; }
  return sendAll(s, (const char*)h, hl) && (n == 0 || sendAll(s, (const char*)data, n));
}
static std::string sha1base64(const std::string& in) {
  BCRYPT_ALG_HANDLE alg; unsigned char hash[20] = {};
  BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA1_ALGORITHM, nullptr, 0);
  BCryptHash(alg, nullptr, 0, (PUCHAR)in.data(), (ULONG)in.size(), hash, 20);
  BCryptCloseAlgorithmProvider(alg, 0);
  static const char* b = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string o;
  for (int i = 0; i < 20; i += 3) {
    unsigned v = hash[i] << 16 | (i + 1 < 20 ? hash[i + 1] << 8 : 0) | (i + 2 < 20 ? hash[i + 2] : 0);
    o += b[v >> 18 & 63]; o += b[v >> 12 & 63]; o += i + 1 < 20 ? b[v >> 6 & 63] : '='; o += i + 2 < 20 ? b[v & 63] : '=';
  }
  return o;
}
static std::string header(const std::string& req, const char* name) {
  std::string lower = req; std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);
  std::string key = std::string("\r\n") + name + ":";
  std::transform(key.begin(), key.end(), key.begin(), ::tolower);
  size_t p = lower.find(key); if (p == std::string::npos) return {};
  p += key.size(); size_t e = req.find("\r\n", p);
  std::string v = req.substr(p, e - p);
  v.erase(0, v.find_first_not_of(" \t")); v.erase(v.find_last_not_of(" \t") + 1);
  return v;
}
static std::string urlDecode(const std::string& s) {
  std::string o;
  for (size_t i = 0; i < s.size(); i++) {
    if (s[i] == '%' && i + 2 < s.size()) { o += (char)strtol(s.substr(i + 1, 2).c_str(), nullptr, 16); i += 2; }
    else o += s[i] == '+' ? ' ' : s[i];
  }
  return o;
}
static std::string queryParam(const std::string& path, const char* name) {
  size_t q = path.find('?'); if (q == std::string::npos) return {};
  std::string qs = "&" + path.substr(q + 1), key = std::string("&") + name + "=";
  size_t p = qs.find(key); if (p == std::string::npos) return {};
  p += key.size(); size_t e = qs.find('&', p);
  return urlDecode(qs.substr(p, e == std::string::npos ? std::string::npos : e - p));
}
static void httpReply(SOCKET s, const char* status, const std::string& origin, const std::string& type, const std::string& body) {
  std::string r = std::string("HTTP/1.1 ") + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " + std::to_string(body.size()) +
    "\r\nCache-Control: no-store\r\nConnection: close\r\n";
  if (!origin.empty()) r += "Access-Control-Allow-Origin: " + origin + "\r\nAccess-Control-Allow-Private-Network: true\r\nAccess-Control-Allow-Headers: *\r\nVary: Origin\r\n";
  r += "\r\n" + body;
  sendAll(s, r.data(), r.size());
}

static void streamCapture(SOCKET s, DWORD pid, const std::wstring& exe) {
  HANDLE ev = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  ComPtr<IAudioClient> client; ComPtr<IAudioCaptureClient> cap; WAVEFORMATEX wf;
  HRESULT hr = startProcessCapture(pid, client, cap, ev, wf);
  if (FAILED(hr)) {
    char msg[160]; sprintf_s(msg, "{\"error\":\"capture failed (0x%08lX)\"}", (unsigned long)hr);
    wsSend(s, 1, msg, strlen(msg)); wsSend(s, 8, nullptr, 0);
    logf("capture of pid %lu failed: 0x%08lX", pid, (unsigned long)hr);
    CloseHandle(ev); return;
  }
  std::string hello = "{\"rate\":48000,\"channels\":2,\"pid\":" + std::to_string(pid) + ",\"exe\":\"" + jsonEsc(toUtf8(exe)) + "\"}";
  wsSend(s, 1, hello.data(), hello.size());
  logf("streaming %ls (pid %lu)", exe.c_str(), pid);

  // watch for the page closing the socket
  std::atomic<bool> alive{ true };
  std::thread reader([&] {
    char buf[512];
    for (;;) { int k = recv(s, buf, sizeof buf, 0); if (k <= 0) break; if ((buf[0] & 0x0F) == 8) break; }
    alive = false;
  });

  std::vector<char> out; out.reserve(48000);
  ULONGLONG lastSend = GetTickCount64();
  while (alive) {
    WaitForSingleObject(ev, 50);
    UINT32 packet = 0;
    while (SUCCEEDED(cap->GetNextPacketSize(&packet)) && packet) {
      BYTE* data; UINT32 frames; DWORD flags;
      if (FAILED(cap->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) break;
      size_t bytes = (size_t)frames * wf.nBlockAlign;
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) out.insert(out.end(), bytes, 0);
      else out.insert(out.end(), (char*)data, (char*)data + bytes);
      cap->ReleaseBuffer(frames);
    }
    ULONGLONG now = GetTickCount64();
    if (!out.empty() && (out.size() >= 1920 || now - lastSend > 30)) { // ~10 ms chunks
      if (!wsSend(s, 2, out.data(), out.size())) break;
      out.clear(); lastSend = now;
    }
  }
  client->Stop();
  shutdown(s, SD_BOTH);
  reader.join();
  CloseHandle(ev);
  logf("stopped %ls", exe.c_str());
}

static void handleClient(SOCKET s) {
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  std::string req; char buf[4096];
  while (req.find("\r\n\r\n") == std::string::npos && req.size() < 16384) {
    int k = recv(s, buf, sizeof buf, 0); if (k <= 0) break; req.append(buf, k);
  }
  size_t sp1 = req.find(' '), sp2 = req.find(' ', sp1 + 1);
  std::string method = req.substr(0, sp1), path = sp1 == std::string::npos ? "" : req.substr(sp1 + 1, sp2 - sp1 - 1);
  std::string origin = header(req, "Origin");
  bool ok = origin.empty() ? false : originAllowed(origin);

  if (!ok) {
    httpReply(s, "403 Forbidden", "", "text/plain", "AppAudioBridge only answers the Game Clips Generator page.");
  } else if (method == "OPTIONS") {
    httpReply(s, "204 No Content", origin, "text/plain", "");
  } else if (path.rfind("/apps", 0) == 0) {
    httpReply(s, "200 OK", origin, "application/json", listAppsJson());
  } else if (path.rfind("/capture", 0) == 0 && !header(req, "Sec-WebSocket-Key").empty()) {
    DWORD pid = (DWORD)strtoul(queryParam(path, "pid").c_str(), nullptr, 10);
    std::wstring exe = fromUtf8(queryParam(path, "exe"));
    if (!pid && !exe.empty()) pid = findRootByExe(exe);
    if (pid && exe.empty()) { auto m = snapshotProcs(); auto it = m.find(pid); if (it != m.end()) exe = it->second.exe; }
    std::string accept = sha1base64(header(req, "Sec-WebSocket-Key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    std::string r = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n";
    sendAll(s, r.data(), r.size());
    if (!pid) {
      std::string msg = "{\"error\":\"" + jsonEsc(toUtf8(exe.empty() ? L"app" : exe)) + " is not running\"}";
      wsSend(s, 1, msg.data(), msg.size()); wsSend(s, 8, nullptr, 0);
    } else streamCapture(s, pid, exe);
  } else if (path.rfind("/ping", 0) == 0) {
    httpReply(s, "200 OK", origin, "application/json", "{\"ok\":true,\"name\":\"AppAudioBridge\",\"version\":1}");
  } else {
    httpReply(s, "404 Not Found", origin, "text/plain", "not found");
  }
  closesocket(s);
  CoUninitialize();
}

int main() {
  SetConsoleTitleW(L"AppAudioBridge - Game Clips Generator");
  WSADATA w; WSAStartup(MAKEWORD(2, 2), &w);
  SOCKET ls = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  sockaddr_in a{}; a.sin_family = AF_INET; a.sin_port = htons(PORT); inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
  if (bind(ls, (sockaddr*)&a, sizeof a) != 0 || listen(ls, 16) != 0) {
    printf("Could not listen on 127.0.0.1:%d - is AppAudioBridge already running?\n", PORT);
    Sleep(5000); return 1;
  }
  printf("AppAudioBridge is running on 127.0.0.1:%d\n", PORT);
  printf("Leave this window open while you record. Close it to stop.\n\n");
  fflush(stdout);
  for (;;) {
    SOCKET c = accept(ls, nullptr, nullptr);
    if (c == INVALID_SOCKET) continue;
    std::thread(handleClient, c).detach();
  }
}
