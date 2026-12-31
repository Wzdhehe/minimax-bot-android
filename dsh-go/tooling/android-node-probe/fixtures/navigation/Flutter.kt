// SPDX-License-Identifier: AGPL-3.0-only
package io.flutter.plugin.common
class MethodChannel {
 interface Result {fun success(result:Any?); fun error(code:String,message:String?,details:Any?); fun notImplemented()}
 fun invokeMethod(name:String,data:Any?,result:Result?=null){}
}
