// SPDX-License-Identifier: AGPL-3.0-only
// Verification-addon binding only; receives explicit FDs, never filesystem paths.
#include <node.h>
#include <sqlite3.h>
#include <sys/stat.h>
extern "C" int mbot_register_precreated_fd_vfs(const char* const*, const int*, int);
extern "C" int mbot_bunny_fd_vfs_metadata(int, struct stat*, int*);
extern "C" int mbot_fd_vfs_metadata(int, struct stat*, int*);
extern "C" int mbot_register_readonly_snapshot_fd(int, char*, int);
namespace {
void ReadOnlySnapshot(const v8::FunctionCallbackInfo<v8::Value>& args) {
  auto* isolate = args.GetIsolate();
  auto context = isolate->GetCurrentContext();
  char name[64]{};
  if (args.Length() != 1 || !args[0]->IsInt32() ||
      mbot_register_readonly_snapshot_fd(args[0].As<v8::Int32>()->Value(), name, sizeof(name)) != SQLITE_OK) {
    auto error = v8::Exception::Error(v8::String::NewFromUtf8Literal(isolate, "fd_vfs_snapshot_unavailable")).As<v8::Object>();
    error->Set(context, v8::String::NewFromUtf8Literal(isolate, "code"),
      v8::String::NewFromUtf8Literal(isolate, "fd_vfs_snapshot_unavailable")).Check();
    isolate->ThrowException(error); return;
  }
  args.GetReturnValue().Set(v8::String::NewFromUtf8(isolate, name).ToLocalChecked());
}

template<bool Bunny>
void Metadata(const v8::FunctionCallbackInfo<v8::Value>& args) {
  auto* isolate = args.GetIsolate();
  auto context = isolate->GetCurrentContext();
  struct stat info{};
  int present = 0;
  if (args.Length() != 1 || !args[0]->IsInt32() ||
      (Bunny ? mbot_bunny_fd_vfs_metadata : mbot_fd_vfs_metadata)(args[0].As<v8::Int32>()->Value(), &info, &present) != SQLITE_OK ||
      info.st_size > 9007199254740991LL) {
    auto error = v8::Exception::Error(v8::String::NewFromUtf8Literal(isolate, "fd_vfs_metadata_unavailable")).As<v8::Object>();
    error->Set(context, v8::String::NewFromUtf8Literal(isolate, "code"),
      v8::String::NewFromUtf8Literal(isolate, "fd_vfs_metadata_unavailable")).Check();
    isolate->ThrowException(error); return;
  }
  auto result = v8::Object::New(isolate);
  result->Set(context, v8::String::NewFromUtf8Literal(isolate, "present"), v8::Boolean::New(isolate, present != 0)).Check();
  result->Set(context, v8::String::NewFromUtf8Literal(isolate, "mode"), v8::Integer::NewFromUnsigned(isolate, info.st_mode)).Check();
  result->Set(context, v8::String::NewFromUtf8Literal(isolate, "size"), v8::Number::New(isolate, static_cast<double>(info.st_size))).Check();
  args.GetReturnValue().Set(result);
}

void Configure(const v8::FunctionCallbackInfo<v8::Value>& args) {
  auto* isolate = args.GetIsolate();
  if (args.Length() != 4 && args.Length() != 8) { isolate->ThrowException(v8::Exception::Error(v8::String::NewFromUtf8Literal(isolate, "fd_vfs_input_invalid"))); return; }
  int fds[8];
  for (int i=0; i<args.Length(); ++i) {
    if (!args[i]->IsInt32() || (fds[i] = args[i].As<v8::Int32>()->Value()) < 3) {
      isolate->ThrowException(v8::Exception::Error(v8::String::NewFromUtf8Literal(isolate, "fd_vfs_input_invalid"))); return;
    }
  }
  const char* names[] = {"state.db", "state.db-wal", "state.db-shm", "state.db-journal",
                         "bunny.db", "bunny.db-wal", "bunny.db-shm", "bunny.db-journal"};
  const int result = mbot_register_precreated_fd_vfs(names, fds, args.Length());
  if (result != SQLITE_OK) {
    const char* code = result == SQLITE_MISUSE ? "SQLITE_MISUSE" : result == SQLITE_NOTFOUND ? "SQLITE_NOTFOUND" :
      result == SQLITE_CANTOPEN ? "SQLITE_CANTOPEN" : "fd_vfs_unavailable";
    auto error = v8::Exception::Error(v8::String::NewFromUtf8Literal(isolate, "fd_vfs_unavailable")).As<v8::Object>();
    error->Set(isolate->GetCurrentContext(), v8::String::NewFromUtf8Literal(isolate, "code"),
      v8::String::NewFromUtf8(isolate, code).ToLocalChecked()).Check();
    isolate->ThrowException(error); return;
  }
  args.GetReturnValue().Set(true);
}
}
void MbotInstallFdVfsBinding(v8::Local<v8::Object> exports, v8::Local<v8::Context> context) {
  auto* isolate = context->GetIsolate();
  exports->Set(context, v8::String::NewFromUtf8Literal(isolate, "setFdVfs"), v8::Function::New(context, Configure).ToLocalChecked()).Check();
  exports->Set(context, v8::String::NewFromUtf8Literal(isolate, "fdVfsMetadata"), v8::Function::New(context, Metadata<false>).ToLocalChecked()).Check();
  exports->Set(context, v8::String::NewFromUtf8Literal(isolate, "bunnyFdVfsMetadata"), v8::Function::New(context, Metadata<true>).ToLocalChecked()).Check();
  exports->Set(context, v8::String::NewFromUtf8Literal(isolate, "fdVfsReadOnlySnapshot"), v8::Function::New(context, ReadOnlySnapshot).ToLocalChecked()).Check();
}
